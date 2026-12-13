import { describe, expect, it } from "vitest";
import { menuAccelerator } from "./macMenu";

describe("menuAccelerator", () => {
  it("converts stored shortcuts to menu accelerators", () => {
    expect(menuAccelerator("meta+n")).toBe("Cmd+N");
    expect(menuAccelerator("meta+shift+b")).toBe("Cmd+Shift+B");
    expect(menuAccelerator("meta+alt+shift+space")).toBe("Cmd+Alt+Shift+Space");
    expect(menuAccelerator("meta+,")).toBe("Cmd+Comma");
  });

  it("leaves keys without an accelerator name unbound", () => {
    expect(menuAccelerator("meta+?")).toBeUndefined();
    expect(menuAccelerator("")).toBeUndefined();
  });
});
