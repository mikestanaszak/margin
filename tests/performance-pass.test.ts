import { describe, expect, it, vi } from "vitest";
vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: vi.fn() }),
}));
import {
  extractOutlineItems,
} from "../src/features/preview/Outline";
import {
  noteListVirtualizationThreshold,
  shouldVirtualizeNoteList,
  virtualNoteRowHeight,
} from "../src/features/library/NoteList";
import {
  createLargeLibraryFixture,
  createLongNoteFixture,
} from "./performance-fixtures";

describe("large-library performance fixtures", () => {
  it("extracts a long-note outline within an interactive budget", () => {
    const start = performance.now();
    const outline = extractOutlineItems(createLongNoteFixture());

    expect(outline).toHaveLength(600);
    expect(performance.now() - start).toBeLessThan(250);
  });

  it("uses virtualization only for large note lists", () => {
    const library = createLargeLibraryFixture();

    expect(library).toHaveLength(1_000);
    expect(shouldVirtualizeNoteList(library.length)).toBe(true);
    expect(
      shouldVirtualizeNoteList(noteListVirtualizationThreshold - 1),
    ).toBe(false);
    expect(virtualNoteRowHeight).toBe(92);
  });
});
