import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() =>
  vi.fn((command: string) =>
    Promise.resolve(
      command === "list_note_versions"
        ? [
            { id: "2000.md", saved: 2000 },
            { id: "1000.md", saved: 1000 },
          ]
        : "# Plan\n\nEarlier text\n",
    ),
  ),
);
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { VersionHistoryDialog } from "./VersionHistoryDialog";

describe("Version history", () => {
  it("shows the newest version and restores the chosen one", async () => {
    const onRestore = vi.fn();
    render(
      <VersionHistoryDialog
        notePath="/library/Plan.md"
        noteTitle="Plan"
        libraryPath="/library"
        onRestore={onRestore}
        onClose={() => undefined}
      />,
    );
    await screen.findByText("Earlier text");
    const versions = screen.getAllByRole("button", { name: /1970/ });
    expect(versions).toHaveLength(2);
    fireEvent.click(versions[1]);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("read_note_version", {
        path: "/library/Plan.md",
        version: "1000.md",
        libraryPath: "/library",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    expect(onRestore).toHaveBeenCalledWith("# Plan\n\nEarlier text\n", 1000);
  });
});
