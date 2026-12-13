import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Modal } from "../../components/Modal";
import { native, type NoteVersion } from "../../services/native";
import "./history.css";

const savedFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** Lists earlier saved copies of a note and restores one on request. */
export function VersionHistoryDialog({
  notePath,
  noteTitle,
  libraryPath,
  onRestore,
  onClose,
}: {
  notePath: string;
  noteTitle: string;
  libraryPath: string;
  onRestore: (body: string, saved: number) => void;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [selected, setSelected] = useState<NoteVersion | null>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    native
      .listNoteVersions(notePath, libraryPath)
      .then((found) => {
        setVersions(found);
        setSelected(found[0] ?? null);
      })
      .catch((reason) => setError(String(reason)));
  }, [notePath, libraryPath]);
  useEffect(() => {
    if (!selected) return;
    let current = true;
    native
      .readNoteVersion(notePath, selected.id, libraryPath)
      .then((text) => current && setBody(text))
      .catch((reason) => current && setError(String(reason)));
    return () => {
      current = false;
    };
  }, [notePath, libraryPath, selected]);
  return (
    <Modal
      className="version-history"
      label="Version history"
      onClose={onClose}
    >
      <header>
        <h2>Version history</h2>
        <p>{noteTitle}</p>
      </header>
      {error && <p className="version-history-error">{error}</p>}
      {versions?.length === 0 && (
        <p className="version-history-empty">
          No earlier versions yet. Margin keeps a copy every ten minutes while
          you edit, so check back after you have been working on this note.
        </p>
      )}
      {!!versions?.length && (
        <div className="version-history-body">
          <nav aria-label="Saved versions">
            {versions.map((version) => (
              <button
                type="button"
                key={version.id}
                className={version.id === selected?.id ? "selected" : ""}
                onClick={() => setSelected(version)}
              >
                {savedFormat.format(version.saved)}
              </button>
            ))}
          </nav>
          <article className="preview version-history-preview">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown>
          </article>
        </div>
      )}
      <footer>
        <button type="button" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="primary"
          disabled={!selected || !body}
          onClick={() => selected && onRestore(body, selected.saved)}
        >
          Restore this version
        </button>
      </footer>
    </Modal>
  );
}
