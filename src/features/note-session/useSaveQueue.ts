import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
} from "react";
import { listen } from "@tauri-apps/api/event";
import type { NoteDocument } from "../../app/types";
import { hasUnsavedChanges, rebaseServerRewrite } from "../../note-utils";
import { native } from "../../services/native";
import type { NoteSessionAction, NoteSessionConflict } from "./note-session";

export type FailedSaveRecovery = {
  draft: NoteDocument;
  libraryPath: string;
  message: string;
};

function normalizedFilePath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
export function pathIsInLibrary(path: string, library: string) {
  const file = normalizedFilePath(path);
  const root = normalizedFilePath(library);
  return file === root || file.startsWith(`${root}/`);
}

type SaveQueueOptions = {
  /** The open note's current draft. */
  note: NoteDocument | null;
  conflict: NoteSessionConflict | null;
  libraryRef: MutableRefObject<string | null>;
  activePathRef: MutableRefObject<string | null>;
  noteRef: MutableRefObject<NoteDocument | null>;
  /** The saved state of the open note. */
  baseline: MutableRefObject<NoteDocument | null>;
  internallyMovedPath: MutableRefObject<string | null>;
  dispatchNoteSession: Dispatch<NoteSessionAction>;
  setStatus: (status: string) => void;
  setActivePath: (path: string) => void;
  /** Reports a successful save; `paths` are the note's paths before it. */
  onSaved: (saved: NoteDocument, paths: [string, string]) => void;
};

/**
 * Autosave: one ordered save queue per note, path tracking across renames,
 * failed-save recovery, the native dirty flag, and flushing saves on quit.
 */
export function useSaveQueue({
  note,
  conflict,
  libraryRef,
  activePathRef,
  noteRef,
  baseline,
  internallyMovedPath,
  dispatchNoteSession,
  setStatus,
  setActivePath,
  onSaved,
}: SaveQueueOptions) {
  const [pendingSaveCount, setPendingSaveCount] = useState(0);
  const [failedSaveRecoveries, setFailedSaveRecoveries] = useState<
    Map<string, FailedSaveRecovery>
  >(() => new Map());
  const noteBaselines = useRef(new Map<string, NoteDocument>());
  const savedPathAliases = useRef(new Map<string, string>());
  const saveQueueKeys = useRef(new Map<string, string>());
  const saveQueues = useRef(new Map<string, Promise<boolean>>());
  const latestSaveDrafts = useRef(new Map<string, NoteDocument>());
  const failedSaveRecoveriesRef = useRef(new Map<string, FailedSaveRecovery>());
  const enqueueSaveRef = useRef<(draft: NoteDocument) => Promise<boolean>>(
    async () => false,
  );
  const lastReportedDirty = useRef<boolean | null>(null);
  const latestQuitRequestId = useRef(0);
  const activeQuitRequestId = useRef<number | null>(null);
  const quitFlushTail = useRef(Promise.resolve());
  const setFailedSaveRecovery = useCallback(
    (queueKey: string, recovery: FailedSaveRecovery | null) => {
      const next = new Map(failedSaveRecoveriesRef.current);
      if (recovery) next.set(queueKey, recovery);
      else next.delete(queueKey);
      failedSaveRecoveriesRef.current = next;
      setFailedSaveRecoveries(next);
    },
    [],
  );
  const queueKeyForPath = useCallback((path: string) => {
    const aliasedPath = savedPathAliases.current.get(path) ?? path;
    return (
      saveQueueKeys.current.get(path) ??
      saveQueueKeys.current.get(aliasedPath) ??
      aliasedPath
    );
  }, []);
  const rememberLatestDraft = useCallback(
    (draft: NoteDocument) => {
      const ownedDraft = { ...draft, tags: [...draft.tags] };
      latestSaveDrafts.current.set(
        queueKeyForPath(ownedDraft.path),
        ownedDraft,
      );
      return ownedDraft;
    },
    [queueKeyForPath],
  );
  const retireOwnedDraft = useCallback(
    (queueKey: string, candidate: NoteDocument) => {
      if (latestSaveDrafts.current.get(queueKey) !== candidate) return false;
      latestSaveDrafts.current.delete(queueKey);

      const retiredPaths = new Set<string>();
      for (const [path, mappedQueueKey] of saveQueueKeys.current) {
        if (mappedQueueKey !== queueKey) continue;
        retiredPaths.add(path);
        saveQueueKeys.current.delete(path);
      }
      for (const [path, savedPath] of savedPathAliases.current) {
        if (!retiredPaths.has(path) && !retiredPaths.has(savedPath)) continue;
        savedPathAliases.current.delete(path);
      }
      return true;
    },
    [],
  );
  /** Resolves a draft to its latest saved path and the baseline stored there. */
  const savedStateFor = useCallback((draft: NoteDocument) => {
    const path = savedPathAliases.current.get(draft.path) ?? draft.path;
    const savedBaseline =
      noteBaselines.current.get(path) ??
      noteBaselines.current.get(draft.path) ??
      null;
    return { path, baseline: savedBaseline };
  }, []);
  const draftIsUnsaved = useCallback(
    (draft: NoteDocument) => {
      const saved = savedStateFor(draft);
      return hasUnsavedChanges({ ...draft, path: saved.path }, saved.baseline);
    },
    [savedStateFor],
  );
  const saveNote = async (
    draft: NoteDocument,
    queueKey: string,
    saveLibrary: string | null,
  ) => {
    if (!saveLibrary || !pathIsInLibrary(draft.path, saveLibrary)) return true;
    const originalPath = draft.path;
    const { path: previousPath, baseline: currentBaseline } =
      savedStateFor(draft);
    const noteToSave = {
      ...draft,
      path: previousPath,
      revision:
        currentBaseline?.path === previousPath
          ? currentBaseline.revision
          : draft.revision,
    };
    if (!hasUnsavedChanges(noteToSave, currentBaseline)) {
      setFailedSaveRecovery(queueKey, null);
      return true;
    }
    try {
      const saveBelongsToActiveNote = () =>
        activePathRef.current === previousPath ||
        activePathRef.current === originalPath;
      const startedActive = saveBelongsToActiveNote();
      if (startedActive) {
        dispatchNoteSession({ type: "saveRequested" });
        setStatus("Saving…");
      }
      const result = await native.saveNote(noteToSave, saveLibrary);
      const isStillActive = saveBelongsToActiveNote();
      if (result.status === "conflict") {
        setFailedSaveRecovery(queueKey, null);
        dispatchNoteSession({
          type: "saveConflicted",
          disk: result.disk,
          mine: latestSaveDrafts.current.get(queueKey) ?? noteToSave,
          path: previousPath,
          libraryPath: saveLibrary,
        });
        if (isStillActive) setStatus("Save conflict: the note changed on disk");
        return false;
      }
      if (result.status === "error") {
        const recoveryDraft =
          latestSaveDrafts.current.get(queueKey) ??
          (isStillActive && noteRef.current?.path === originalPath
            ? noteRef.current
            : noteToSave);
        setFailedSaveRecovery(queueKey, {
          draft: recoveryDraft,
          libraryPath: saveLibrary,
          message: result.message,
        });
        if (isStillActive) {
          dispatchNoteSession({
            type: "saveFailed",
            message: result.message,
          });
          setStatus(`Save failed: ${result.message}`);
        }
        return false;
      }
      const saved = result.note;
      setFailedSaveRecovery(queueKey, null);
      const pathChanged = saved.path !== previousPath;
      const priorAliases = [...savedPathAliases.current];
      const aliasedPaths = new Set([originalPath, previousPath]);
      let foundEarlierAlias = true;
      while (foundEarlierAlias) {
        foundEarlierAlias = false;
        for (const [path, target] of priorAliases) {
          if (!aliasedPaths.has(target) || aliasedPaths.has(path)) continue;
          aliasedPaths.add(path);
          foundEarlierAlias = true;
        }
      }
      for (const path of aliasedPaths) {
        if (path === saved.path) savedPathAliases.current.delete(path);
        else savedPathAliases.current.set(path, saved.path);
        saveQueueKeys.current.set(path, queueKey);
        if (path !== saved.path) noteBaselines.current.delete(path);
      }
      saveQueueKeys.current.set(saved.path, queueKey);
      noteBaselines.current.set(saved.path, saved);
      const ownedDraft = latestSaveDrafts.current.get(queueKey);
      if (ownedDraft)
        latestSaveDrafts.current.set(queueKey, {
          ...ownedDraft,
          body: rebaseServerRewrite(
            noteToSave.body,
            saved.body,
            ownedDraft.body,
          ),
          path: saved.path,
          revision: saved.revision,
          updated: saved.updated,
          created: saved.created,
          updated_at: saved.updated_at,
        });
      if (isStillActive) {
        activePathRef.current = saved.path;
        baseline.current = saved;
        if (pathChanged) {
          internallyMovedPath.current = saved.path;
          setActivePath(saved.path);
        }
      }
      dispatchNoteSession({
        type: "saveSucceeded",
        note: saved,
        previousPath,
        savedDraft: noteToSave,
      });
      onSaved(saved, [originalPath, previousPath]);
      if (isStillActive) setStatus("Saved");
      return true;
    } catch (error) {
      const recoveryDraft =
        latestSaveDrafts.current.get(queueKey) ??
        (noteRef.current?.path === originalPath ? noteRef.current : noteToSave);
      setFailedSaveRecovery(queueKey, {
        draft: recoveryDraft,
        libraryPath: saveLibrary,
        message: String(error),
      });
      if (activePathRef.current === draft.path) {
        dispatchNoteSession({
          type: "saveFailed",
          message: String(error),
        });
        setStatus(`Save failed: ${String(error)}`);
      }
      return false;
    }
  };
  const trackQueue = useCallback(
    (queueKey: string, queued: Promise<boolean>) => {
      setPendingSaveCount((count) => count + 1);
      saveQueues.current.set(queueKey, queued);
      void queued.finally(() => {
        if (saveQueues.current.get(queueKey) === queued)
          saveQueues.current.delete(queueKey);
        setPendingSaveCount((count) => Math.max(0, count - 1));
      });
      return queued;
    },
    [],
  );
  const enqueueSave = (
    draft: NoteDocument,
    saveLibrary = libraryRef.current,
  ) => {
    const queuedDraft = rememberLatestDraft(draft);
    const queueKey = queueKeyForPath(queuedDraft.path);
    const previous = saveQueues.current.get(queueKey) ?? Promise.resolve();
    const queued = previous
      .catch(() => undefined)
      .then(async (previousSaved) => {
        // Already-queued work must not silently retry a failed save or conflict.
        if (previousSaved === false) return false;
        if (!saveLibrary || !pathIsInLibrary(queuedDraft.path, saveLibrary)) {
          retireOwnedDraft(queueKey, queuedDraft);
          return true;
        }
        // An earlier queue entry may already have saved the newest draft and
        // retired its aliases. Never replay that entry's captured old path.
        let nextDraft = latestSaveDrafts.current.get(queueKey);
        if (!nextDraft) return true;
        while (true) {
          if (!(await saveNote(nextDraft, queueKey, saveLibrary))) return false;
          const latestDraft = latestSaveDrafts.current.get(queueKey);
          if (!latestDraft) return true;
          if (!draftIsUnsaved(latestDraft)) {
            retireOwnedDraft(queueKey, latestDraft);
            return true;
          }
          nextDraft = { ...latestDraft, tags: [...latestDraft.tags] };
        }
      });
    return trackQueue(queueKey, queued);
  };
  enqueueSaveRef.current = enqueueSave;
  /**
   * Runs `work` in a note's save queue: no save of that note starts until it
   * settles, and the saves behind it carry whatever edits it made. `work`
   * must handle its own errors.
   */
  const runInSaveQueue = useCallback(
    (path: string, work: () => Promise<void>) => {
      const queueKey = queueKeyForPath(path);
      const previous =
        saveQueues.current.get(queueKey) ?? Promise.resolve(true);
      return trackQueue(
        queueKey,
        previous
          .catch(() => false)
          .then(async (previousSaved) => {
            await work();
            return previousSaved;
          }),
      );
    },
    [queueKeyForPath, trackQueue],
  );
  useEffect(() => {
    if (!note) return;
    const queueKey = queueKeyForPath(note.path);
    const ownedDraft = latestSaveDrafts.current.get(queueKey);
    if (
      !ownedDraft ||
      saveQueues.current.has(queueKey) ||
      failedSaveRecoveriesRef.current.has(queueKey)
    )
      return;
    const currentPath = savedStateFor(note).path;
    if (
      !draftIsUnsaved(note) &&
      !hasUnsavedChanges(
        {
          ...ownedDraft,
          path:
            savedPathAliases.current.get(ownedDraft.path) ?? ownedDraft.path,
        },
        { ...note, path: currentPath },
      )
    )
      retireOwnedDraft(queueKey, ownedDraft);
  }, [
    draftIsUnsaved,
    failedSaveRecoveries,
    note,
    pendingSaveCount,
    queueKeyForPath,
    retireOwnedDraft,
    savedStateFor,
  ]);
  const activeNoteDirty = Boolean(
    note && hasUnsavedChanges(note, baseline.current),
  );
  const nativeDirty =
    activeNoteDirty ||
    pendingSaveCount > 0 ||
    failedSaveRecoveries.size > 0 ||
    Boolean(conflict);
  useEffect(() => {
    if (lastReportedDirty.current === nativeDirty) return;
    lastReportedDirty.current = nativeDirty;
    void native.setDirtyState(nativeDirty).catch(() => {
      if (lastReportedDirty.current === nativeDirty)
        lastReportedDirty.current = null;
    });
  }, [nativeDirty]);
  useEffect(() => {
    let disposed = false;
    let unlistenRequest: (() => void) | undefined;
    let unlistenCancellation: (() => void) | undefined;
    void listen<{ requestId: number }>("margin://request-quit", (event) => {
      const requestId = event.payload.requestId;
      if (
        !Number.isSafeInteger(requestId) ||
        requestId <= 0 ||
        requestId <= latestQuitRequestId.current
      )
        return;
      latestQuitRequestId.current = requestId;
      activeQuitRequestId.current = requestId;
      quitFlushTail.current = quitFlushTail.current
        .catch(() => undefined)
        .then(async () => {
          const requestIsActive = () =>
            !disposed &&
            requestId === latestQuitRequestId.current &&
            requestId === activeQuitRequestId.current;
          if (!requestIsActive()) return;

          const unsavedManagedNote = () => {
            const currentNote = noteRef.current;
            const currentLibrary = libraryRef.current;
            return currentNote &&
              currentLibrary &&
              pathIsInLibrary(currentNote.path, currentLibrary) &&
              hasUnsavedChanges(currentNote, baseline.current)
              ? currentNote
              : null;
          };
          let saved = true;
          while (saved && requestIsActive()) {
            const currentNote = unsavedManagedNote();
            if (currentNote)
              saved = (await enqueueSaveRef.current(currentNote)) && saved;

            while (requestIsActive() && saveQueues.current.size > 0) {
              const pending = [...new Set(saveQueues.current.values())];
              const results = await Promise.all(
                pending.map((queue) => queue.catch(() => false)),
              );
              if (!requestIsActive()) break;
              saved = results.every(Boolean) && saved;
              await Promise.resolve();
            }

            if (!requestIsActive() || !saved) break;
            if (!unsavedManagedNote() && saveQueues.current.size === 0) break;
          }

          if (!requestIsActive()) return;
          saved = saved && failedSaveRecoveriesRef.current.size === 0;
          activeQuitRequestId.current = null;
          await native
            .completeQuitRequest(requestId, saved)
            .catch(() => undefined);
        });
    }).then((removeListener) => {
      if (disposed) removeListener();
      else unlistenRequest = removeListener;
    });
    void listen<{ requestId: number }>("margin://cancel-quit", (event) => {
      const requestId = event.payload.requestId;
      if (
        Number.isSafeInteger(requestId) &&
        requestId > 0 &&
        activeQuitRequestId.current === requestId
      )
        activeQuitRequestId.current = null;
    }).then((removeListener) => {
      if (disposed) removeListener();
      else unlistenCancellation = removeListener;
    });
    return () => {
      disposed = true;
      activeQuitRequestId.current = null;
      unlistenRequest?.();
      unlistenCancellation?.();
    };
  }, []);

  return {
    pendingSaveCount,
    failedSaveRecoveries,
    failedSaveRecoveriesRef,
    setFailedSaveRecovery,
    noteBaselines,
    savedPathAliases,
    saveQueues,
    latestSaveDrafts,
    queueKeyForPath,
    rememberLatestDraft,
    retireOwnedDraft,
    savedStateFor,
    draftIsUnsaved,
    enqueueSave,
    enqueueSaveRef,
    runInSaveQueue,
  };
}
