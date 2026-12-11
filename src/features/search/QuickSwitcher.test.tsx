import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { QuickSwitcher } from "./QuickSwitcher";

const notes = [
  {
    path: "C:/Notes/Work/Project Alpha.md",
    title: "Project Alpha",
    tags: ["work", "planning"],
    body: "# Project Alpha\nRelease checklist",
  },
  {
    path: "C:/Notes/Personal/Café ideas.md",
    title: "Café ideas",
    tags: ["personal"],
    body: "Espresso tasting notes",
  },
  {
    path: "C:/Notes/Reference.md",
    title: "Reference",
    tags: ["alpha"],
    body: "A project is mentioned only in the body",
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const nativeFailure = {
  then: (_resolve: (value: never) => void, reject: (reason: unknown) => void) =>
    reject(new Error("native index unavailable")),
};

describe("quick switcher", () => {
  beforeEach(() => invoke.mockReset());

  it("uses native ranked results and selects the active result with Enter", async () => {
    invoke.mockImplementation((command: string, args?: { query: string }) =>
      Promise.resolve(
        command === "search_library" && args?.query ? [notes[1]] : notes,
      ),
    );
    const onSelect = vi.fn();
    render(
      <QuickSwitcher
        library="C:/Notes"
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Find a note" });
    fireEvent.change(input, { target: { value: "cafe" } });
    expect(
      await screen.findByRole("option", { name: /Café ideas/ }),
    ).toBeInTheDocument();
    expect(invoke).toHaveBeenLastCalledWith("search_library", {
      libraryPath: "C:/Notes",
      query: "cafe",
      scope: "notes",
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(notes[1]);
  });

  it("supports recent results, arrow navigation, Escape, and an empty state", async () => {
    invoke.mockImplementation((command: string, args?: { query: string }) =>
      Promise.resolve(
        command === "search_library" && args?.query ? [] : notes,
      ),
    );
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <QuickSwitcher
        library="C:/Notes"
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Find a note" });
    await screen.findByRole("option", { name: /Project Alpha/ });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(notes[1]);
    fireEvent.change(input, { target: { value: "no-result-here" } });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("No matching notes"),
    );
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows existing tags in results without an editing control", async () => {
    invoke.mockResolvedValue(notes);
    render(
      <QuickSwitcher
        library="C:/Notes"
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    );

    const tagLabels = await screen.findByText("#work #planning", {
      exact: true,
    });
    expect(tagLabels.querySelectorAll("button, input")).toHaveLength(0);
  });

  it("cannot select an old result while a new query is loading", async () => {
    const pending = deferred<typeof notes>();
    invoke
      .mockResolvedValueOnce([notes[0]])
      .mockReturnValueOnce(pending.promise);
    const onSelect = vi.fn();
    render(
      <QuickSwitcher
        library="C:/Notes"
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Find a note" });
    await screen.findByRole("option", { name: /Project Alpha/ });

    fireEvent.change(input, { target: { value: "new query" } });
    expect(
      screen.queryByRole("option", { name: /Project Alpha/ }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("distinguishes a native search error from no matches", async () => {
    invoke.mockImplementation((command: string) =>
      command === "search_library" ? nativeFailure : Promise.resolve(undefined),
    );
    render(
      <QuickSwitcher
        library="C:/Notes"
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(
      await screen.findByText("Search is unavailable right now."),
    ).toHaveAttribute("role", "status");
    expect(screen.queryByText("No matching notes")).not.toBeInTheDocument();
  });
});
