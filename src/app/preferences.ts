import { useEffect } from "react";
import { isMac } from "../platform";
import { clamp } from "../note-utils";
import { templatesStorageKey } from "../features/templates/templates";
import type { Shortcuts } from "../features/settings/SettingsDialog";

// Storage keys predate the Margin name; keep them so existing preferences load.
export const storageKeys = {
  legacyLibrary: "markdown-notes.library-path",
  favorites: "markdown-notes.pinned",
  shortcuts: "markdown-notes.shortcuts",
  quickImportDefault: "markdown-notes.quick-import-default",
  templates: templatesStorageKey,
  libraryPaneWidth: "markdown-notes.library-pane-width",
  outlinePaneWidth: "markdown-notes.outline-pane-width",
  splitRatio: "markdown-notes.split-ratio",
  editorFont: "margin.editor-font",
  readingFont: "margin.reading-font",
  textZoom: "margin.text-zoom",
} as const;

export type EditorFont = "mono" | "sans";

export function loadEditorFont(): EditorFont {
  return localStorage.getItem(storageKeys.editorFont) === "sans"
    ? "sans"
    : "mono";
}

export type ReadingFont = "sans" | "rounded" | "serif";

export function loadReadingFont(): ReadingFont {
  const saved = localStorage.getItem(storageKeys.readingFont);
  return saved === "rounded" || saved === "serif" ? saved : "sans";
}

export const textZoomLimits = { min: 0.7, max: 2, step: 0.1 } as const;

/** Clamps a text zoom factor to the supported range, rounded to tenths. */
export function clampTextZoom(value: number) {
  const { min, max } = textZoomLimits;
  return Math.round(clamp(value, min, max) * 10) / 10;
}

export function loadTextZoom(): number {
  const saved = Number(localStorage.getItem(storageKeys.textZoom));
  return saved ? clampTextZoom(saved) : 1;
}

export const defaultShortcuts: Shortcuts = {
  newNote: isMac ? "meta+n" : "ctrl+n",
  search: isMac ? "meta+k" : "ctrl+k",
  switcher: isMac ? "meta+p" : "ctrl+p",
  save: isMac ? "meta+s" : "ctrl+s",
  view: isMac ? "meta+e" : "ctrl+e",
  sidebar: isMac ? "meta+shift+b" : "ctrl+shift+b",
  outline: isMac ? "meta+shift+o" : "ctrl+shift+o",
  quickCapture: isMac ? "meta+alt+shift+space" : "ctrl+alt+shift+space",
};
const legacySidebarShortcuts = isMac
  ? ["meta+\\", "meta+alt+b"]
  : ["ctrl+\\", "ctrl+alt+b"];

function readJson<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function loadShortcuts(): Shortcuts {
  const saved = readJson<Partial<Shortcuts>>(storageKeys.shortcuts, {});
  return {
    ...defaultShortcuts,
    ...saved,
    sidebar:
      !saved.sidebar || legacySidebarShortcuts.includes(saved.sidebar)
        ? defaultShortcuts.sidebar
        : saved.sidebar,
  };
}

export function loadFavorites(): string[] {
  const saved = readJson<unknown>(storageKeys.favorites, []);
  return Array.isArray(saved)
    ? saved.filter((path): path is string => typeof path === "string")
    : [];
}

export function loadPaneWidth(key: string, fallback: number) {
  const value = localStorage.getItem(key);
  if (!value?.trim()) return fallback;
  const saved = Number(value);
  return Number.isFinite(saved) ? clamp(saved, 180, 520) : fallback;
}

/** Writes a preference whenever it changes. */
export function usePersistedPreference(key: string, value: unknown) {
  useEffect(() => {
    try {
      localStorage.setItem(
        key,
        typeof value === "string" ? value : JSON.stringify(value),
      );
    } catch {
      // Preferences are conveniences; the app keeps working without storage.
    }
  }, [key, value]);
}
