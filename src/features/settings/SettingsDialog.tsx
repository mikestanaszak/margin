import { useState, type KeyboardEvent } from "react";
import "./settings.css";
import { all as highlightLanguages } from "lowlight";
import type { NoteSummary } from "../../app/types";
import type { ReadingFont } from "../../app/preferences";
import { Modal } from "../../components/Modal";
import type { UpdatePhase } from "../updater/update-controller";
import { formatShortcut, normalizedKey } from "../../note-utils";
import { paletteOptions, type Palette } from "../../appearance";
import { CascadingNoteOptions } from "../library/LibraryNavigation";

type ShortcutId =
  | "newNote"
  | "search"
  | "switcher"
  | "save"
  | "view"
  | "sidebar"
  | "outline"
  | "quickCapture";
export type Shortcuts = Record<ShortcutId, string>;

const shortcutLabels: Record<ShortcutId, string> = {
  newNote: "New note",
  search: "Search",
  switcher: "Quick switcher",
  save: "Save",
  view: "Edit / preview",
  sidebar: "Show / hide library",
  outline: "Toggle outline",
  quickCapture: "Quick capture (global)",
};
const codeBlockLanguages = Object.keys(highlightLanguages).sort();

function ShortcutRecorder({
  value,
  onChange,
}: {
  value: string;
  onChange: (shortcut: string) => void;
}) {
  const capture = (event: KeyboardEvent<HTMLInputElement>) => {
    if (["Meta", "Control", "Alt", "Shift"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const parts = [
      event.metaKey && "meta",
      event.ctrlKey && "ctrl",
      event.altKey && "alt",
      event.shiftKey && "shift",
      normalizedKey(event),
    ].filter(Boolean);
    if (parts.length > 1) onChange(parts.join("+"));
  };
  return (
    <input
      className="shortcut-recorder"
      aria-label="Shortcut"
      readOnly
      value={formatShortcut(value)}
      onKeyDown={capture}
    />
  );
}

type SettingsTab =
  | "general"
  | "appearance"
  | "editor"
  | "shortcuts"
  | "capture";
const settingsTabs: [SettingsTab, string, string][] = [
  [
    "general",
    "General",
    "M8 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4",
  ],
  [
    "appearance",
    "Appearance",
    "M8 1.5a6.5 6.5 0 1 0 0 13z M8 1.5a6.5 6.5 0 0 1 0 13",
  ],
  ["editor", "Editor", "M5.5 4.5 2 8l3.5 3.5 M10.5 4.5 14 8l-3.5 3.5"],
  [
    "shortcuts",
    "Shortcuts",
    "M1.5 4.5h13v7h-13z M4 7h1 M7 7h2 M11 7h1 M5 9.5h6",
  ],
  ["capture", "Capture", "M3 2.5h10v11H3z M5.5 6h5 M5.5 8.5h5 M5.5 11h3"],
];

export function SettingsDialog({
  theme,
  onTheme,
  editorFont,
  onEditorFont,
  readingFont,
  onReadingFont,
  palette,
  onPalette,
  shortcuts,
  onShortcuts,
  quickCaptureStatus,
  library,
  quickImportTargets,
  quickImportDefaultPath,
  onQuickImportDefaultPath,
  onManageTemplates,
  updateState,
  updateMessage,
  onCheckForUpdates,
  onChangeLibrary,
  onClose,
}: {
  theme: "system" | "light" | "dark";
  onTheme: (theme: "system" | "light" | "dark") => void;
  editorFont: "mono" | "sans";
  onEditorFont: (font: "mono" | "sans") => void;
  readingFont: ReadingFont;
  onReadingFont: (font: ReadingFont) => void;
  palette: Palette;
  onPalette: (palette: Palette) => void;
  shortcuts: Shortcuts;
  onShortcuts: (shortcuts: Shortcuts) => void;
  quickCaptureStatus: string;
  library: string | null;
  quickImportTargets: NoteSummary[];
  quickImportDefaultPath: string;
  onQuickImportDefaultPath: (path: string) => void;
  onManageTemplates?: () => void;
  updateState: UpdatePhase;
  updateMessage: string;
  onCheckForUpdates: () => void;
  onChangeLibrary: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const selectedDefault = quickImportTargets.some(
    (note) => note.path === quickImportDefaultPath,
  )
    ? quickImportDefaultPath
    : "";
  return (
    <Modal
      className="settings-dialog"
      backdropClassName="settings-backdrop"
      label="Settings"
      onClose={onClose}
    >
      <header>
        <div
          className="settings-tabs"
          role="tablist"
          aria-label="Settings sections"
        >
          {settingsTabs.map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d={icon} />
              </svg>
              {label}
            </button>
          ))}
        </div>
        <button
          className="settings-close"
          aria-label="Close settings"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="settings-pane" role="tabpanel">
        {tab === "general" && (
          <>
            <h3>Library</h3>
            <div className="settings-group">
              <div className="setting-row">
                <span className="setting-text">
                  Notes folder
                  <small title={library ?? undefined}>
                    {library ? shortPath(library) : "No library selected"}
                  </small>
                </span>
                <button type="button" onClick={onChangeLibrary}>
                  Change library
                </button>
              </div>
            </div>
            <h3>Templates & daily notes</h3>
            <div className="settings-group">
              <div className="setting-row">
                <span className="setting-text">
                  Templates
                  <small>
                    Reusable Markdown templates. Today makes a dated note in
                    your Daily folder from the Daily note template.
                  </small>
                </span>
                <button type="button" onClick={onManageTemplates}>
                  Manage templates
                </button>
              </div>
            </div>
            <h3>Updates</h3>
            <div className="settings-group">
              <div className="setting-row">
                <span className="setting-text">
                  Software update
                  <small>Check GitHub for the latest signed Margin release.</small>
                  {updateMessage && (
                    <small role="status" aria-live="polite">
                      {updateMessage}
                    </small>
                  )}
                </span>
                <button
                  type="button"
                  onClick={onCheckForUpdates}
                  disabled={updateState === "checking"}
                >
                  {updateState === "checking" ? "Checking…" : "Check for updates"}
                </button>
              </div>
            </div>
          </>
        )}
        {tab === "appearance" && (
          <div className="settings-group">
            <label className="setting-row">
              Appearance
              <select
                value={theme}
                onChange={(event) =>
                  onTheme(event.target.value as "system" | "light" | "dark")
                }
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <fieldset className="setting-row palette-picker">
              <legend>Palette</legend>
              <div className="palette-options">
                {paletteOptions.map(({ id, label }) => (
                  <label className="palette-option" data-palette={id} key={id}>
                    <input
                      type="radio"
                      name="palette"
                      value={id}
                      checked={palette === id}
                      onChange={() => onPalette(id)}
                    />
                    <span className="palette-swatch" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="setting-row">
              Editor font
              <select
                value={editorFont}
                onChange={(event) =>
                  onEditorFont(event.target.value === "sans" ? "sans" : "mono")
                }
              >
                <option value="mono">Monospace</option>
                <option value="sans">Sans-serif</option>
              </select>
            </label>
            <label className="setting-row">
              Preview font
              <select
                value={readingFont}
                onChange={(event) =>
                  onReadingFont(event.target.value as ReadingFont)
                }
              >
                <option value="sans">System</option>
                <option value="rounded">Rounded</option>
                <option value="serif">Serif</option>
              </select>
            </label>
          </div>
        )}
        {tab === "editor" && (
          <>
            <h3>Code blocks</h3>
            <div className="settings-group code-language-docs">
              <p>
                Name a language after the opening fence, for example{" "}
                <code>```typescript</code>. The full Highlight.js grammar set
                is included.
              </p>
              <details>
                <summary>
                  {codeBlockLanguages.length} supported language names
                </summary>
                <div>
                  {codeBlockLanguages.map((language) => (
                    <code key={language}>{language}</code>
                  ))}
                </div>
              </details>
            </div>
          </>
        )}
        {tab === "shortcuts" && (
          <>
            <h3>Keyboard shortcuts</h3>
            <div className="settings-group">
              {(Object.keys(shortcutLabels) as ShortcutId[]).map((id) => (
                <label key={id} className="setting-row">
                  <span>{shortcutLabels[id]}</span>
                  <ShortcutRecorder
                    value={shortcuts[id]}
                    onChange={(value) =>
                      onShortcuts({ ...shortcuts, [id]: value })
                    }
                  />
                </label>
              ))}
            </div>
            <p className="settings-note">
              Click a shortcut and press its new combination.{" "}
              {quickCaptureStatus}
            </p>
          </>
        )}
        {tab === "capture" && (
          <>
            <h3>Quick capture imports</h3>
            <div className="settings-group">
              <label className="setting-row">
                <span>Default import note</span>
                <select
                  value={selectedDefault}
                  onChange={(event) =>
                    onQuickImportDefaultPath(event.target.value)
                  }
                >
                  <option value="">Choose each time</option>
                  <CascadingNoteOptions targets={quickImportTargets} />
                </select>
              </label>
            </div>
            <p className="settings-note">
              Preselected whenever you import a Daily capture. You can still
              pick another note, or make a separate note in any folder.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Shortens a library path for display: home becomes `~`, and the middle of a
 * long path collapses to `…` so its last folders stay readable. */
export function shortPath(path: string) {
  const home = path.replace(/^(\/Users\/|\/home\/|[A-Za-z]:[\\/]Users[\\/])[^\\/]+/, "~");
  const parts = home.split(/[\\/]/);
  if (home.length <= 44 || parts.length <= 4) return home;
  return [parts[0], "…", ...parts.slice(-2)].join("/");
}
