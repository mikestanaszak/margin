import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function readText(relativePath: string) {
  return readFileSync(join(repositoryRoot, relativePath), "utf8");
}

function readJson<T>(relativePath: string): T {
  return JSON.parse(readText(relativePath)) as T;
}

function parseCsp(policy: string) {
  const directives = new Map<string, string[]>();
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) directives.set(name, sources);
  }
  return directives;
}

const isLocalhostOrigin = (source: string) => /^[a-z]+:\/\/localhost(:\d+)?\/?$/i.test(source);

describe("desktop security configuration", () => {
  it("does not register superseded snapshot commands", () => {
    const source = readText("src-tauri/src/lib.rs");
    const handler = /generate_handler!\[([^\]]*)\]/.exec(source)?.[1];
    expect(handler).toBeDefined();
    const commands = handler!
      .replace(/\/\/.*$/gm, "")
      .split(",")
      .map((command) => command.trim())
      .filter(Boolean);

    expect(commands).toContain("load_library_snapshot");
    for (const command of ["load_library", "load_folders", "load_trash", "rename_note"]) {
      expect(commands).not.toContain(command);
    }
  });

  it("keeps development sources and global file globs out of production", () => {
    const config = readJson<{
      build: { frontendDist: string; devUrl?: string };
      app: { security: { csp: string; devCsp?: string; assetProtocol: { scope: string[] } } };
    }>("src-tauri/tauri.conf.json");
    const { security } = config.app;

    expect(config.build.frontendDist).toBe("../dist");
    expect(config.build.devUrl).toBe("http://localhost:1420");
    expect(security.assetProtocol.scope).toEqual(["$HOME/**"]);

    const csp = parseCsp(security.csp);
    expect(csp.get("script-src")).toEqual(["'self'"]);
    for (const [directive, sources] of csp) {
      for (const source of sources) {
        expect(source, directive).not.toBe("'unsafe-eval'");
        expect(isLocalhostOrigin(source), `${directive} ${source}`).toBe(false);
      }
    }

    const devConnect = parseCsp(security.devCsp ?? "").get("connect-src");
    expect(devConnect).toEqual(
      expect.arrayContaining(["http://localhost:1420", "ws://localhost:1420"]),
    );

    const lockedPackages = [...readText("src-tauri/Cargo.lock").matchAll(/^name = "([^"]+)"/gm)].map(
      ([, name]) => name,
    );
    expect(lockedPackages).toContain("tauri");
    expect(lockedPackages).not.toContain("tauri-plugin-localhost");
  });

  it("grants plugin permissions only to the window that uses them", () => {
    const capabilities = Object.fromEntries(
      readdirSync(join(repositoryRoot, "src-tauri/capabilities"))
        .filter((file) => file.endsWith(".json"))
        .map((file) => {
          const { windows, permissions } = readJson<{ windows: string[]; permissions: string[] }>(
            `src-tauri/capabilities/${file}`,
          );
          return [file, { windows, permissions }];
        }),
    );

    expect(capabilities).toEqual({
      "default.json": { windows: ["main", "capture"], permissions: ["core:default"] },
      "desktop.json": {
        windows: ["main"],
        permissions: [
          "dialog:allow-open",
          "updater:allow-check",
          "updater:allow-download-and-install",
          "process:allow-restart",
          "core:window:allow-start-dragging",
          "core:window:allow-set-theme",
        ],
      },
    });
  });
});

describe("workflow supply-chain configuration", () => {
  it("pins every external action to an immutable commit", () => {
    const workflowDirectory = ".github/workflows";
    const workflows = readdirSync(join(repositoryRoot, workflowDirectory)).filter((file) =>
      /\.ya?ml$/.test(file),
    );
    expect(workflows.length).toBeGreaterThan(0);

    for (const workflow of workflows) {
      const actionReferences = [
        ...readText(`${workflowDirectory}/${workflow}`).matchAll(
          /^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/gm,
        ),
      ].map(([, reference]) => reference);

      expect(actionReferences.length, workflow).toBeGreaterThan(0);
      for (const reference of actionReferences) {
        expect(reference, `${workflow}: ${reference}`).toMatch(/^[\w.-]+\/[\w./-]+@[a-f0-9]{40}$/);
      }
    }
  });

  it("does not overstate what manual-download checksums prove", () => {
    const readme = readText("README.md");
    expect(readme).toMatch(/signed in-app updates/i);
    expect(readme).toMatch(/Authenticode/);
    expect(readme).toMatch(/notarization/i);
  });
});
