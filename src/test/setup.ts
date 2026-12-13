import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// Full-app renders can take over a second on shared CI runners (notably
// Windows), so give findBy/waitFor more room than the 1s default.
configure({ asyncUtilTimeout: 5000 });
afterEach(() => cleanup());

Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => undefined;
}

if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

const svgElementPrototype = SVGElement.prototype as SVGElement & {
  getBBox?: () => DOMRect;
};
if (!svgElementPrototype.getBBox) {
  svgElementPrototype.getBBox = () => new DOMRect(0, 0, 100, 20);
}
