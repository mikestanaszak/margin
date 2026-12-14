import React from "react";
import "./library.css";
import type { NoteSummary } from "../../app/types";
import { isDailyFolder } from "../../note-utils";
import { moveBetweenNotes } from "./NoteList";

type LibraryFilter = "all" | "today" | "favorites" | "trash" | "folder";

type LibraryNavigationProps = {
  filter: LibraryFilter;
  selectedFolder?: string;
  noteCount: number;
  favoriteCount: number;
  trashCount: number;
  folders: string[];
  folderCounts: Record<string, number>;
  collapsedFolders: string[];
  library: string | null;
  indexWarningCount: number;
  newNoteShortcut: string;
  onNewNote: () => void;
  onShowAll: () => void;
  onOpenToday: () => void;
  onShowFavorites: () => void;
  onShowTrash: () => void;
  onCreateFolder: () => void;
  onSelectFolder: (folder: string) => void;
  onToggleFolder: (folder: string) => void;
  onAddSubfolder: (folder: string) => void;
  onRenameFolder: (folder: string) => void;
  onDeleteFolder: (folder: string) => void;
  onChangeLibrary: () => void;
  onOpenSettings: () => void;
  /** An update button, shown in the footer when a release is available. */
  update?: React.ReactNode;
  /** The library search field, under the title bar. */
  search?: React.ReactNode;
  /** Library notes, nested under their folders in the tree. */
  notes?: NoteSummary[];
  renderNote?: (note: NoteSummary) => React.ReactNode;
  /** A flat list (search results, Favorites, Trash) shown in place of the tree. */
  list?: React.ReactNode;
  /** Search results replace the whole navigation. */
  searching?: boolean;
};

const navIcons = {
  all: "M3.5 2.5h7l2 2v9h-9z M5.5 6.5h5 M5.5 9h5 M5.5 11.5h3",
  today: "M2.5 3.5h11v10h-11z M2.5 6.5h11 M5.5 2v3 M10.5 2v3",
  favorites:
    "m8 2 1.8 3.8 4.1.5-3 2.9.8 4.1L8 11.3l-3.7 2 .8-4.1-3-2.9 4.1-.5z",
  trash: "M3 4.5h10 M6 4.5V3h4v1.5 M4.5 4.5l.7 9h5.6l.7-9",
};

function NavIcon({ path }: { path: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export function LibraryNavigation({
  filter,
  selectedFolder,
  noteCount,
  favoriteCount,
  trashCount,
  folders,
  folderCounts,
  collapsedFolders,
  library,
  indexWarningCount,
  newNoteShortcut,
  onNewNote,
  onShowAll,
  onOpenToday,
  onShowFavorites,
  onShowTrash,
  onCreateFolder,
  onSelectFolder,
  onToggleFolder,
  onAddSubfolder,
  onRenameFolder,
  onDeleteFolder,
  onChangeLibrary,
  onOpenSettings,
  update,
  search,
  notes = [],
  renderNote,
  list,
  searching = false,
}: LibraryNavigationProps) {
  return (
    <aside className="sidebar" aria-label="Library navigation">
      {/* Empty title bar area: drags the window and, on macOS, holds the traffic lights. */}
      <div className="sidebar-titlebar" data-tauri-drag-region="deep">
        <button
          className="new-note"
          aria-label="New note"
          title={`New note (${newNoteShortcut})`}
          onClick={onNewNote}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M12.5 8.5v4.5h-10v-10h4.5 M7 9l.4-1.9 5.2-5.2 1.5 1.5-5.2 5.2z" />
          </svg>
        </button>
      </div>
      {search}
      <nav onKeyDown={moveBetweenNotes}>
        {!searching && (
          <>
            <button
              className={filter === "all" ? "nav-item selected" : "nav-item"}
              onClick={onShowAll}
            >
              <NavIcon path={navIcons.all} />
              <span>All notes</span>
              <small>{noteCount}</small>
            </button>
            <button
              className={filter === "today" ? "nav-item selected" : "nav-item"}
              onClick={onOpenToday}
            >
              <NavIcon path={navIcons.today} />
              <span>Today</span>
            </button>
            <button
              className={
                filter === "favorites" ? "nav-item selected" : "nav-item"
              }
              onClick={onShowFavorites}
            >
              <NavIcon path={navIcons.favorites} />
              <span>Favorites</span>
              <small>{favoriteCount}</small>
            </button>
            <button
              className={filter === "trash" ? "nav-item selected" : "nav-item"}
              onClick={onShowTrash}
            >
              <NavIcon path={navIcons.trash} />
              <span>Trash</span>
              <small>{trashCount}</small>
            </button>
          </>
        )}
        {list || (
          <>
            <div className="section-heading">
              <p className="section-label">Library</p>
              <button
                type="button"
                aria-label="Create folder"
                title="New folder"
                onClick={onCreateFolder}
              >
                ＋
              </button>
            </div>
            <FolderTree
              folders={folders}
              counts={folderCounts}
              selected={selectedFolder}
              collapsed={collapsedFolders}
              onSelect={onSelectFolder}
              onToggle={onToggleFolder}
              onAddSubfolder={onAddSubfolder}
              onRename={onRenameFolder}
              onDelete={onDeleteFolder}
              notes={notes}
              renderNote={renderNote}
            />
          </>
        )}
      </nav>
      <div className="library-control">
        {update}
        <div className="library-control-row">
          <button onClick={onChangeLibrary}>Change library</button>
          <button
            className="settings-button"
            aria-label="Settings"
            title="Settings"
            onClick={onOpenSettings}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" />
              <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
            </svg>
          </button>
        </div>
        <p title={library ?? undefined}>
          {library ? library.split(/[\\/]/).pop() : "No library selected"}
        </p>
        {indexWarningCount > 0 && (
          <p className="index-warning" role="status">
            {indexWarningCount}{" "}
            {indexWarningCount === 1 ? "file could" : "files could"} not be
            indexed
          </p>
        )}
      </div>
    </aside>
  );
}

export function FolderTree({
  folders,
  counts,
  selected,
  collapsed,
  onSelect,
  onToggle,
  onAddSubfolder,
  onRename,
  onDelete,
  notes = [],
  renderNote,
}: {
  notes?: NoteSummary[];
  renderNote?: (note: NoteSummary) => React.ReactNode;
  folders: string[];
  counts: Record<string, number>;
  selected?: string;
  collapsed: string[];
  onSelect: (folder: string) => void;
  onToggle: (folder: string) => void;
  onAddSubfolder: (folder: string) => void;
  onRename: (folder: string) => void;
  onDelete: (folder: string) => void;
}) {
  // Notes can sit in folders the index has not listed (yet); show those too.
  const allFolders = [...folders];
  for (const note of renderNote ? notes : []) {
    const parts = note.folder.split("/").filter(Boolean);
    parts.forEach((_, index) => {
      const folder = parts.slice(0, index + 1).join("/");
      if (!allFolders.includes(folder)) allFolders.push(folder);
    });
  }
  const children = (parent: string) =>
    allFolders.filter(
      (folder) =>
        (folder.includes("/")
          ? folder.slice(0, folder.lastIndexOf("/"))
          : "") === parent,
    );
  const notesIn = (folder: string) =>
    renderNote
      ? notes
          .filter((note) => note.folder === folder)
          .sort(
            (left, right) =>
              left.title.localeCompare(right.title, undefined, {
                numeric: true,
              }) * (isDailyFolder(folder) ? -1 : 1),
          )
      : [];
  const noteRows = (folder: string, depth: number) =>
    notesIn(folder).map((note) => (
      <div
        key={note.path}
        className="tree-note"
        style={{ "--folder-depth": depth } as React.CSSProperties}
      >
        {renderNote?.(note)}
      </div>
    ));
  const render = (parent: string, depth: number): React.ReactNode =>
    children(parent).map((folder) => {
      const nested = children(folder);
      const hasChildren = nested.length > 0 || notesIn(folder).length > 0;
      const isCollapsed = collapsed.includes(folder);
      const name = folder.slice(folder.lastIndexOf("/") + 1);
      return (
        <React.Fragment key={folder}>
          <div
            className={`folder-row ${selected === folder ? "selected" : ""}`}
            style={{ "--folder-depth": depth } as React.CSSProperties}
          >
            {hasChildren ? (
              <button
                type="button"
                className={`folder-disclosure ${isCollapsed ? "collapsed" : ""}`}
                aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${name}`}
                aria-expanded={!isCollapsed}
                onClick={() => onToggle(folder)}
              >
                <span>▾</span>
              </button>
            ) : (
              <span className="folder-spacer" />
            )}
            <button
              type="button"
              className="folder-button"
              onClick={() => onSelect(folder)}
              onDoubleClick={() => onRename(folder)}
              title="Double-click to rename"
            >
              <FolderIcon />
              <span className="folder-name">{name}</span>
              <small>{counts[folder] || 0}</small>
            </button>
            <button
              type="button"
              className="folder-add"
              title={`Add subfolder to ${name}`}
              aria-label={`Add subfolder to ${name}`}
              onClick={() => onAddSubfolder(folder)}
            >
              ＋
            </button>
            <button
              type="button"
              className="folder-delete"
              title={`Delete ${name} (moves it to Trash)`}
              aria-label={`Delete ${name}`}
              onClick={() => onDelete(folder)}
            >
              ×
            </button>
          </div>
          {!isCollapsed && render(folder, depth + 1)}
          {!isCollapsed && noteRows(folder, depth + 1)}
        </React.Fragment>
      );
    });
  return (
    <div className="folder-tree">
      {render("", 0)}
      {noteRows("", 0)}
    </div>
  );
}
function FolderIcon() {
  return (
    <svg className="folder-icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M2.5 5.75c0-.97.78-1.75 1.75-1.75h3.84l1.72 2.05h6.44c.97 0 1.75.78 1.75 1.75v6.45c0 1.1-.9 2-2 2H4.5c-1.1 0-2-.9-2-2V5.75Z" />
    </svg>
  );
}

function folderOptionLabel(folder: string) {
  const parts = folder.split("/");
  return `${"—".repeat(parts.length - 1)}▾ ${parts[parts.length - 1]}`;
}
export function CascadingFolderOptions({ folders }: { folders: string[] }) {
  return (
    <>
      {[...folders]
        .sort((left, right) => left.localeCompare(right))
        .map((folder) => (
          <option key={folder} value={folder}>
            {folderOptionLabel(folder)}
          </option>
        ))}
    </>
  );
}
export function CascadingNoteOptions({
  targets,
  folders = [],
}: {
  targets: NoteSummary[];
  folders?: string[];
}) {
  const allFolders = [
    ...new Set([
      ...folders,
      ...targets.map((target) => target.folder).filter(Boolean),
    ]),
  ].sort((left, right) => left.localeCompare(right));
  const directNotes = (folder: string) =>
    targets
      .filter((target) => target.folder === folder)
      .sort((left, right) => left.title.localeCompare(right.title));
  const children = (folder: string) =>
    allFolders.filter(
      (candidate) =>
        (candidate.includes("/")
          ? candidate.slice(0, candidate.lastIndexOf("/"))
          : "") === folder,
    );
  const render = (folder: string, depth: number): React.ReactNode[] =>
    children(folder).flatMap((child) => {
      const name = child.slice(child.lastIndexOf("/") + 1);
      return [
        <option key={`folder-${child}`} value={`folder-${child}`} disabled>
          {"—".repeat(depth)}▾ {name}
        </option>,
        ...directNotes(child).map((note) => (
          <option key={note.path} value={note.path}>
            {"—".repeat(depth + 1)}• {note.title}
          </option>
        )),
        ...render(child, depth + 1),
      ];
    });
  return (
    <>
      {directNotes("").map((note) => (
        <option key={note.path} value={note.path}>
          • {note.title}
        </option>
      ))}
      {render("", 0)}
    </>
  );
}
