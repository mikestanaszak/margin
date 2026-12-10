import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("toolchain configuration", () => {
  it("keeps every packaged application version in step", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const tauri = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
    const cargoVersion = /^version = "([^"]+)"$/m.exec(cargo)?.[1];

    expect(tauri.version).toBe(pkg.version);
    expect(cargoVersion).toBe(pkg.version);
  });
});
