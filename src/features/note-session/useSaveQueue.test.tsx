import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { NoteDocument } from "../../app/types";
import { native } from "../../services/native";
import { useSaveQueue } from "./useSaveQueue";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../services/native", () => ({
  native: {
    saveNote: vi.fn(),
    setDirtyState: vi.fn(() => Promise.resolve()),
    completeQuitRequest: vi.fn(() => Promise.resolve()),
  },
}));

const saved: NoteDocument = {
  path: "C:/Notes/Images.md",
  title: "Images",
  tags: [],
  body: "# Images\n",
  updated: 1,
  revision: "r1",
};

it("holds a note's saves until work in its queue has made its edit", async () => {
  const saveNote = vi.mocked(native.saveNote);
  saveNote.mockImplementation(async (note) => ({
    status: "saved",
    note: { ...note, revision: "r2" },
  }));
  const { result } = renderHook(() =>
    useSaveQueue({
      note: saved,
      conflict: null,
      libraryRef: { current: "C:/Notes" },
      activePathRef: { current: saved.path },
      noteRef: { current: saved },
      baseline: { current: saved },
      internallyMovedPath: { current: null },
      dispatchNoteSession: () => undefined,
      setStatus: () => undefined,
      setActivePath: () => undefined,
      onSaved: () => undefined,
    }),
  );
  result.current.noteBaselines.current.set(saved.path, saved);

  let finishImport: () => void = () => undefined;
  const importing = new Promise<void>((resolve) => {
    finishImport = resolve;
  });
  const typed = { ...saved, body: "# Images\n\nTyped before pasting\n" };
  const withImage = {
    ...typed,
    body: `${typed.body}![shot](Images.assets/shot.png)\n`,
  };

  await act(async () => {
    const held = result.current.runInSaveQueue(saved.path, async () => {
      await importing;
      // The image now exists on disk; its link reaches the draft here.
      result.current.rememberLatestDraft(withImage);
    });
    // Autosave fires for the text typed before the paste, mid-import.
    const autosave = result.current.enqueueSave(typed);
    await Promise.resolve();
    expect(saveNote).not.toHaveBeenCalled();
    finishImport();
    await held;
    await autosave;
  });

  expect(saveNote).toHaveBeenCalledTimes(1);
  expect(saveNote.mock.calls[0][0].body).toBe(withImage.body);
});
