import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import type { NoteSummary } from "../../app/types";
import { useModalLayer } from "../../components/Modal";
import { useLibrarySearch } from "./useLibrarySearch";
import "./quick-switcher.css";

interface QuickSwitcherProps {
  library: string | null;
  onSelect: (note: NoteSummary) => void;
  onClose: () => void;
}

const quickSwitcherResultLimit = 10;

export function QuickSwitcher({
  library,
  onSelect,
  onClose,
}: QuickSwitcherProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const generatedId = useId();
  const listboxId = `quick-switcher-${generatedId}`;
  const search = useLibrarySearch({ library, query, scope: "all" });
  const results = search.results.slice(0, quickSwitcherResultLimit);

  useModalLayer(onClose);
  useEffect(() => setActiveIndex(0), [query]);
  useEffect(() => inputRef.current?.focus(), []);

  const choose = (index: number) => {
    const result = results[index];
    if (result) onSelect(result);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) =>
        results.length ? (current + 1) % results.length : 0,
      );
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) =>
        results.length ? (current - 1 + results.length) % results.length : 0,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(activeIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };
  const stopPropagation = (event: MouseEvent) => event.stopPropagation();

  return (
    <div className="nr-switcher-backdrop" onMouseDown={onClose}>
      <section
        className="nr-switcher"
        role="dialog"
        aria-modal="true"
        aria-label="Quick switcher"
        onMouseDown={stopPropagation}
      >
        <label className="nr-visually-hidden" htmlFor={`${listboxId}-input`}>
          Find a note
        </label>
        <div className="nr-switcher-field">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.75" />
            <path d="m10.5 10.5 3.25 3.25" />
          </svg>
          <input
            ref={inputRef}
            id={`${listboxId}-input`}
            role="combobox"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-expanded="true"
            aria-activedescendant={
              results.length ? `${listboxId}-option-${activeIndex}` : undefined
            }
            placeholder="Jump to a note…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
        <div
          id={listboxId}
          role="listbox"
          aria-label="Matching notes"
          className="nr-switcher-results"
        >
          {results.map((note, index) => (
            <button
              id={`${listboxId}-option-${index}`}
              key={note.path}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={
                index === activeIndex
                  ? "nr-switcher-result nr-is-active"
                  : "nr-switcher-result"
              }
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => onSelect(note)}
            >
              <strong>{note.title || "Untitled"}</strong>
              {note.tags.length > 0 && (
                <small>{note.tags.map((tag) => `#${tag}`).join(" ")}</small>
              )}
              {note.folder && <span>{note.folder}</span>}
            </button>
          ))}
          {!results.length && !search.loading && (
            <p className="nr-switcher-empty" role="status">
              {search.error ?? "No matching notes"}
            </p>
          )}
        </div>
        <footer className="nr-switcher-hint" aria-hidden="true">
          ↑↓ Choose · ↩ Open · esc Close
        </footer>
      </section>
    </div>
  );
}
