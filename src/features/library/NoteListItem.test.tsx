import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatRelativeDate, NoteListItem } from "./NoteListItem";

describe("relative dates", () => {
  it("formats second and day timestamps", () => {
    const now = Date.UTC(2026, 6, 30, 12);
    expect(formatRelativeDate(now, now, "en")).toBe("now");
    expect(formatRelativeDate(now - 24 * 60 * 60 * 1000, now, "en")).toBe("yesterday");
  });
});

describe("note cards", () => {
  it("shows readable Markdown excerpts and exposes open, pin, and context actions", () => {
    const onOpen = vi.fn();
    const onTogglePin = vi.fn();
    const onContextMenu = vi.fn();
    const note = {
      id: "Plan.md",
      path: "C:/Notes/Plan.md",
      title: "Plan",
      tags: ["work"],
      updated: Date.UTC(2026, 6, 29, 12) / 1000,
      excerpt: "# Plan\n- [x] Read [[Project Alpha|the plan]] and **ship it**",
      folder: "",
    };
    render(
      <NoteListItem
        note={note}
        active
        dirty
        pinned
        now={Date.UTC(2026, 6, 30, 12)}
        locale="en"
        onOpen={onOpen}
        onTogglePin={onTogglePin}
        onContextMenu={onContextMenu}
      />,
    );
    expect(screen.getByText("Read the plan and ship it")).toBeInTheDocument();
    expect(screen.getByText("yesterday")).toBeInTheDocument();
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Plan").closest("button")!);
    fireEvent.click(screen.getByRole("button", { name: "Unpin Plan" }));
    fireEvent.contextMenu(screen.getByRole("article"), { clientX: 24, clientY: 36 });
    expect(onOpen).toHaveBeenCalledWith(note);
    expect(onTogglePin).toHaveBeenCalledWith(note);
    expect(onContextMenu).toHaveBeenCalledWith(note, { x: 24, y: 36 });
  });

  it("renders the compact excerpt supplied by a virtualized note list", () => {
    render(
      <NoteListItem
        note={{
          id: "Compact.md",
          path: "C:/Notes/Compact.md",
          title: "Compact",
          tags: [],
          updated: Date.now() / 1000,
          excerpt: "A compact card excerpt, not the full searchable note text.",
          folder: "",
        }}
        onOpen={() => undefined}
      />,
    );

    expect(
      screen.getByText("A compact card excerpt, not the full searchable note text."),
    ).toBeInTheDocument();
  });
});
