import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Runs the real installers against a fake GitHub release, with network and
// platform commands stubbed, so the tests check what the installers do rather
// than how they are written.

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const version = "1.2.3";
const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
const posixPath = (path: string) => path.replace(/\\/g, "/");

type Asset = { name: string; content: string; path?: string };

function makeRelease(assets: Asset[], checksums: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "margin-installer-"));
  mkdirSync(join(root, "assets"));
  for (const { name, content } of assets) writeFileSync(join(root, "assets", name), content);
  writeFileSync(
    join(root, "assets", "SHA256SUMS"),
    Object.entries(checksums)
      .map(([name, hash]) => `${hash}  ${name}\n`)
      .join(""),
  );
  const download = (name: string, path = `v${version}`) =>
    `https://github.com/example/margin/releases/download/${path}/${name}`;
  writeFileSync(
    join(root, "release.json"),
    JSON.stringify({
      tag_name: `v${version}`,
      assets: [...assets, { name: "SHA256SUMS" }].map(({ name, path }) => ({
        name,
        browser_download_url: download(name, path),
      })),
    }),
  );
  return root;
}

function findCommand(candidates: string[], probe: string[]) {
  return candidates.find((command) => spawnSync(command, probe).status === 0);
}

// Git Bash, not the WSL launcher, on Windows runners.
const bash = findCommand(
  process.platform === "win32" ? ["C:\\Program Files\\Git\\bin\\bash.exe", "bash"] : ["bash"],
  ["-c", "exit 0"],
);
const powershell = findCommand(["pwsh", "powershell"], ["-NoProfile", "-Command", "exit 0"]);
// Skip locally when a shell is missing, but never in CI.
const runIn = (shell: string | undefined) => (shell || process.env.CI ? it : it.skip);

const shellStubs = {
  curl: `#!/usr/bin/env bash
output=""; url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output) output="$2"; shift 2 ;;
    -H) shift 2 ;;
    https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
case "$url" in
  https://api.github.com/*) source="$FIXTURE/release.json" ;;
  *) source="$FIXTURE/assets/\${url##*/}" ;;
esac
[[ -f "$source" ]] || exit 22
if [[ -n "$output" ]]; then cp "$source" "$output"; else cat "$source"; fi
`,
  uname: `#!/usr/bin/env bash
if [[ "$1" == "-m" ]]; then echo "$FAKE_MACHINE"; else echo "$FAKE_SYSTEM"; fi
`,
  shasum: `#!/usr/bin/env bash
sha256sum "\${@: -1}"
`,
};

function runShellInstaller(
  installer: string,
  release: string,
  platform: { system: string; machine: string },
) {
  const work = mkdtempSync(join(tmpdir(), "margin-run-"));
  const stubs = join(work, "bin");
  mkdirSync(stubs);
  for (const [name, body] of Object.entries(shellStubs)) {
    writeFileSync(join(stubs, name), body, { mode: 0o755 });
  }
  // Windows checkouts may convert the script to CRLF, which bash rejects.
  const script = join(work, installer);
  writeFileSync(script, readFileSync(join(repositoryRoot, installer), "utf8").replace(/\r\n/g, "\n"));

  const installDir = join(work, "install");
  // Git Bash's launcher puts its own tools first on PATH, so add the stubs
  // from inside the shell, as a /c/... path where cygpath exists.
  const prependStubs = 'PATH="$(cygpath -u "$STUBS" 2>/dev/null || echo "$STUBS"):$PATH" exec bash "$1"';
  const result = spawnSync(bash!, ["-c", prependStubs, "bash", posixPath(script)], {
    encoding: "utf8",
    env: {
      ...process.env,
      STUBS: posixPath(stubs),
      FIXTURE: posixPath(release),
      FAKE_SYSTEM: platform.system,
      FAKE_MACHINE: platform.machine,
      MARGIN_INSTALL_DIR: posixPath(installDir),
      MARGIN_BIN_DIR: posixPath(join(work, "bin-link")),
    },
  });
  return { ...result, installDir };
}

const linux = { system: "Linux", machine: "x86_64" };
const mac = { system: "Darwin", machine: "arm64" };

describe("Linux installer", () => {
  const artifact = `Margin_${version}_amd64.AppImage`;
  const decoys = [
    { name: `Evil${artifact}`, content: "decoy" },
    { name: "Margin_1.2.2_amd64.AppImage", content: "old" },
  ];

  runIn(bash)("installs only the exact versioned AppImage after checking its SHA-256", () => {
    const release = makeRelease([...decoys, { name: artifact, content: "real" }], {
      [artifact]: sha256("real"),
      ...Object.fromEntries(decoys.map(({ name, content }) => [name, sha256(content)])),
    });
    const result = runShellInstaller("install-linux.sh", release, linux);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(result.installDir, "Margin.AppImage"), "utf8")).toBe("real");
  });

  runIn(bash)("rejects releases with only suffix decoys or a duplicate asset", () => {
    for (const assets of [
      decoys,
      [
        { name: artifact, content: "real" },
        { name: artifact, content: "real", path: "decoy" },
      ],
    ]) {
      const release = makeRelease(assets, { [artifact]: sha256("real") });
      const result = runShellInstaller("install-linux.sh", release, linux);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(`exactly one ${artifact} asset`);
    }
  });

  runIn(bash)("refuses an AppImage whose checksum does not match", () => {
    const release = makeRelease([{ name: artifact, content: "tampered" }], {
      [artifact]: sha256("real"),
    });
    const result = runShellInstaller("install-linux.sh", release, linux);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("failed SHA-256 verification");
    expect(existsSync(join(result.installDir, "Margin.AppImage"))).toBe(false);
  });
});

describe("macOS installer", () => {
  const artifact = `Margin_${version}_aarch64.dmg`;

  runIn(bash)("rejects releases with only suffix decoys or a duplicate asset", () => {
    for (const assets of [
      [{ name: `Evil${artifact}`, content: "decoy" }],
      [
        { name: artifact, content: "real" },
        { name: artifact, content: "real", path: "decoy" },
      ],
    ]) {
      const release = makeRelease(assets, { [artifact]: sha256("real") });
      const result = runShellInstaller("install.sh", release, mac);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(`exactly one ${artifact} asset`);
    }
  });

  runIn(bash)("refuses a disk image whose checksum does not match", () => {
    const release = makeRelease([{ name: artifact, content: "tampered" }], {
      [artifact]: sha256("real"),
    });
    const result = runShellInstaller("install.sh", release, mac);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("failed SHA-256 verification");
  });
});

describe("Windows installer", () => {
  const artifact = `Margin_${version}_x64-setup.exe`;
  // Functions take precedence over cmdlets, so these replace network access
  // and process control for the installer run inside this script.
  const harness = `
param([string]$Installer)
function Invoke-RestMethod { param($Uri, $Headers) Get-Content -Raw (Join-Path $env:FIXTURE "release.json") | ConvertFrom-Json }
function Invoke-WebRequest { param($Uri, $OutFile) Copy-Item (Join-Path $env:FIXTURE "assets" ($Uri -split "/")[-1]) $OutFile }
function Get-Process { }
function Stop-Process { }
function Start-Process {
  param($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru)
  Set-Content -LiteralPath $env:LAUNCHED -Value (Split-Path -Leaf $FilePath) -NoNewline
  [pscustomobject]@{ ExitCode = 0 }
}
& $Installer
`;

  function runWindowsInstaller(release: string) {
    const work = mkdtempSync(join(tmpdir(), "margin-run-"));
    const harnessPath = join(work, "harness.ps1");
    const launched = join(work, "launched.txt");
    writeFileSync(harnessPath, harness);
    const result = spawnSync(
      powershell!,
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        harnessPath,
        join(repositoryRoot, "install.ps1"),
      ],
      { encoding: "utf8", env: { ...process.env, FIXTURE: release, LAUNCHED: launched } },
    );
    return { ...result, launched: existsSync(launched) ? readFileSync(launched, "utf8") : null };
  }

  const decoys = [
    { name: `Evil${artifact}`, content: "decoy" },
    { name: "Margin_1.2.2_x64-setup.exe", content: "old" },
  ];

  runIn(powershell)("runs only the exact versioned installer after checking its SHA-256", () => {
    const release = makeRelease([...decoys, { name: artifact, content: "real" }], {
      [artifact]: sha256("real"),
      ...Object.fromEntries(decoys.map(({ name, content }) => [name, sha256(content)])),
    });
    const result = runWindowsInstaller(release);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.launched).toBe(artifact);
  });

  runIn(powershell)("rejects releases with only suffix decoys or a duplicate asset", () => {
    for (const assets of [
      decoys,
      [
        { name: artifact, content: "real" },
        { name: artifact, content: "real", path: "decoy" },
      ],
    ]) {
      const result = runWindowsInstaller(makeRelease(assets, { [artifact]: sha256("real") }));
      expect(result.status).not.toBe(0);
      expect(result.stderr + result.stdout).toContain(`exactly one ${artifact} asset`);
      expect(result.launched).toBeNull();
    }
  });

  runIn(powershell)("refuses an installer whose checksum does not match", () => {
    const release = makeRelease([{ name: artifact, content: "tampered" }], {
      [artifact]: sha256("real"),
    });
    const result = runWindowsInstaller(release);

    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("failed SHA-256 verification");
    expect(result.launched).toBeNull();
  });
});
