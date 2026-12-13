import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
  invoke: vi.fn(() => Promise.resolve()),
}));

import { MarkdownPreview } from "./MarkdownPreview";

const notes = [
  {
    id: "alpha",
    path: "/library/Alpha.md",
    title: "Alpha",
    tags: [],
    updated: 0,
    excerpt: "",
    folder: "",
  },
];

function renderPreview(markdown: string) {
  return render(
    <MarkdownPreview
      markdown={markdown}
      notePath="/library/Plan.md"
      notes={notes}
      onOpen={() => undefined}
      onEditTable={() => undefined}
      onToggleTask={() => undefined}
    />,
  ).container;
}

describe("Markdown preview", () => {
  it("links wiki notes in prose but leaves code literal", () => {
    const preview = renderPreview(
      "See [[Alpha]] and [[Alpha|the first]] or `[[Alpha]]`.\n\n```bash\nif [[ -f a ]]; then echo ok; fi\n```\n",
    );
    const links = [...preview.querySelectorAll("a")];
    expect(links.map((link) => link.textContent)).toEqual([
      "Alpha",
      "the first",
    ]);
    expect(preview.querySelector("p code")?.textContent).toBe("[[Alpha]]");
    expect(preview.querySelector("pre")?.textContent).toContain("[[ -f a ]]");
  });

  it("creates the note a missing wiki link names when clicked", () => {
    const onCreateNote = vi.fn();
    const preview = render(
      <MarkdownPreview
        markdown="See [[Alpha]] and [[New idea|the idea]]."
        notePath="/library/Plan.md"
        notes={notes}
        onOpen={() => undefined}
        onCreateNote={onCreateNote}
        onEditTable={() => undefined}
        onToggleTask={() => undefined}
      />,
    ).container;
    const [existing, missing] = [...preview.querySelectorAll("a")];
    expect(existing.classList.contains("missing-note-link")).toBe(false);
    expect(missing.classList.contains("missing-note-link")).toBe(true);
    fireEvent.click(missing);
    expect(onCreateNote).toHaveBeenCalledWith("New idea");
  });

  it("keeps rendering links with malformed percent escapes", () => {
    const preview = renderPreview("[Budget](100%.md) and ![chart](50%.png)");
    expect(preview.querySelector("a")?.textContent).toBe("Budget");
    expect(preview.querySelector("img")).not.toBeNull();
  });

  it("marks headings with their source line for the outline", () => {
    const preview = renderPreview("# Plan\n\nIntro\n\nNext\n----\n");
    expect(
      [...preview.querySelectorAll("[data-source-line]")].map((heading) =>
        heading.getAttribute("data-source-line"),
      ),
    ).toEqual(["1", "5"]);
  });

  it("copies selected list items as a list, not bare lines", () => {
    const preview = renderPreview(
      "Intro\n\n- **First** item\n- Second\n  1. Nested\n- Third\n",
    );
    const items = preview.querySelectorAll("li");
    const range = document.createRange();
    range.setStart(items[0].firstChild!, 0);
    range.setEnd(items[3], items[3].childNodes.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboard = new Map<string, string>();
    fireEvent.copy(items[0], {
      clipboardData: {
        setData: (type: string, value: string) => clipboard.set(type, value),
      },
    });

    const pasted = document.createElement("div");
    pasted.innerHTML = clipboard.get("text/html")!;
    expect(pasted.querySelector("ul > li > strong")?.textContent).toBe("First");
    expect(pasted.querySelector("ul ol > li")?.textContent).toBe("Nested");
    expect(clipboard.get("text/plain")).toBe(
      "- First item\n- Second\n  1. Nested\n- Third",
    );
  });

  it("copies words inside one list item without a bullet", () => {
    const preview = renderPreview("- Just these words\n");
    const text = preview.querySelector("li")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 5);
    range.setEnd(text, 10);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const clipboard = new Map<string, string>();
    fireEvent.copy(text.parentElement!, {
      clipboardData: {
        setData: (type: string, value: string) => clipboard.set(type, value),
      },
    });
    expect(clipboard.get("text/html")).toBe("these");
    expect(clipboard.get("text/plain")).toBe("these");
  });
});
