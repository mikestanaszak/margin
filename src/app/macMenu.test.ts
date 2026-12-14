import { describe, expect, it } from "vitest";
import { menuAccelerator, zoomCommand } from "./macMenu";
import { clampTextZoom } from "./preferences";

describe("menuAccelerator", () => {
  it("converts stored shortcuts to menu accelerators", () => {
    expect(menuAccelerator("meta+n")).toBe("Cmd+N");
    expect(menuAccelerator("meta+shift+b")).toBe("Cmd+Shift+B");
    expect(menuAccelerator("meta+alt+shift+space")).toBe("Cmd+Alt+Shift+Space");
    expect(menuAccelerator("meta+,")).toBe("Cmd+Comma");
    expect(menuAccelerator("meta+=")).toBe("Cmd+Equal");
    expect(menuAccelerator("meta+-")).toBe("Cmd+Minus");
    expect(menuAccelerator("meta+0")).toBe("Cmd+0");
  });

  it("leaves keys without an accelerator name unbound", () => {
    expect(menuAccelerator("meta+?")).toBeUndefined();
    expect(menuAccelerator("")).toBeUndefined();
  });
});

describe("text zoom", () => {
  const key = (key: string, extra: Partial<KeyboardEventInit> = {}) =>
    new KeyboardEvent("keydown", { key, ctrlKey: true, ...extra });

  it("maps the primary modifier with +, - and 0 to zoom commands", () => {
    expect(zoomCommand(key("="))).toBe("zoomIn");
    expect(zoomCommand(key("+", { shiftKey: true }))).toBe("zoomIn");
    expect(zoomCommand(key("-"))).toBe("zoomOut");
    expect(zoomCommand(key("0"))).toBe("zoomReset");
    expect(zoomCommand(key("=", { ctrlKey: false }))).toBeUndefined();
    expect(zoomCommand(key("=", { altKey: true }))).toBeUndefined();
  });

  it("keeps the zoom factor within its limits in tenths", () => {
    expect(clampTextZoom(1.1 + 0.1)).toBe(1.2);
    expect(clampTextZoom(0.1)).toBe(0.7);
    expect(clampTextZoom(5)).toBe(2);
  });
});
