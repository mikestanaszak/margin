import { memo } from "react";
import type { NoteSummary } from "../../app/types";
import "./note-list-item.css";

type NoteListItemProps = {
  note: NoteSummary;
  active?: boolean;
  dirty?: boolean;
  pinned?: boolean;
  onOpen: (note: NoteSummary) => void;
  onTogglePin?: (note: NoteSummary) => void;
  onContextMenu?: (note: NoteSummary, position: { x: number; y: number }) => void;
  locale?: string;
  now?: number;
};

const relativeUnits: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60 * 1000],
  ["month", 30 * 24 * 60 * 60 * 1000],
  ["week", 7 * 24 * 60 * 60 * 1000],
  ["day", 24 * 60 * 60 * 1000],
  ["hour", 60 * 60 * 1000],
  ["minute", 60 * 1000],
];

/** Formats a millisecond timestamp relative to `now`, such as "yesterday". */
export function formatRelativeDate(time: number, now = Date.now(), locale?: string) {
  const difference = time - now;
  const absolute = Math.abs(difference);
  const [unit, duration] = relativeUnits.find(
    ([, duration]) => absolute >= duration,
  ) ?? ["second", 1000];
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    Math.round(difference / duration),
    unit,
  );
}

function readableExcerpt(excerpt: string) {
  return (
    excerpt
      .replace(/^---[\s\S]*?---\s*/m, "")
      .replace(/^#{1,6}\s+.*$/gm, "")
      // Wiki links are app navigation, not literal text. Their readable label is
      // what belongs in a note card.
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/^[#>*_`~\-]+\s*/gm, "")
      .replace(/\[\s?[xX ]\s?\]\s*/g, "")
      // Images have no readable text in a card.
      .replace(/!\[[^\]]*\]\((?:<[^>]*>|[^)]*)\)/g, "")
      .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|\*|_|~~|`)/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function NoteListItemImpl({
  note,
  active = false,
  dirty = false,
  pinned = false,
  onOpen,
  onTogglePin,
  onContextMenu,
  locale,
  now,
}: NoteListItemProps) {
  const excerpt = readableExcerpt(note.excerpt);
  const updated = note.updated * 1000;
  const title = note.title || "Untitled";
  return (
    <article
      className={`nr-note-item${active ? " nr-is-active" : ""}${dirty ? " nr-has-unsaved" : ""}`}
      data-note-path={note.path}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu?.(note, { x: event.clientX, y: event.clientY });
      }}
    >
      {dirty && (
        <span
          className="nr-note-unsaved"
          role="status"
          aria-label="Unsaved changes"
        />
      )}
      <button
        type="button"
        className="nr-note-main"
        aria-current={active ? "page" : undefined}
        onClick={() => onOpen(note)}
      >
        <span className="nr-note-title">{title}</span>
        {excerpt && <span className="nr-note-excerpt">{excerpt}</span>}
        <span className="nr-note-meta">
          <span
            className="nr-note-tags"
            aria-label={
              note.tags.length ? `Tags: ${note.tags.join(", ")}` : "No tags"
            }
          >
            {note.tags.map((tag) => (
              <span key={tag}>#{tag}</span>
            ))}
          </span>
          <time dateTime={new Date(updated).toISOString()}>
            {formatRelativeDate(updated, now, locale)}
          </time>
        </span>
      </button>
      {onTogglePin && (
        <div className="nr-note-actions">
          <button
            type="button"
            className="nr-note-pin"
            aria-label={`${pinned ? "Unpin" : "Pin"} ${title}`}
            aria-pressed={pinned}
            title={pinned ? "Unpin note" : "Pin note"}
            onClick={() => onTogglePin(note)}
          >
            <span aria-hidden="true">{pinned ? "★" : "☆"}</span>
          </button>
        </div>
      )}
    </article>
  );
}

// A note list can contain hundreds of cards. Keeping each card referentially
// stable lets typing in the active editor avoid repainting every row.
export const NoteListItem = memo(NoteListItemImpl);
