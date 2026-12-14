import {
  Menu,
  MenuItem,
  PredefinedMenuItem,
  Submenu,
} from "@tauri-apps/api/menu";
import type { Shortcuts } from "../features/settings/SettingsDialog";
import { isMac } from "../platform";

export type MenuCommand =
  | keyof Shortcuts
  | "settings"
  | "editMode"
  | "splitMode"
  | "previewMode"
  | "changeLibrary"
  | "history"
  | "emptyTrash"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset";

const zoomKeys: Record<string, MenuCommand> = {
  "=": "zoomIn",
  "+": "zoomIn",
  "-": "zoomOut",
  _: "zoomOut",
  "0": "zoomReset",
};

/** Matches the fixed text zoom keys: Cmd (Ctrl elsewhere) with +, - or 0. */
export function zoomCommand(event: KeyboardEvent): MenuCommand | undefined {
  const primary = isMac ? event.metaKey : event.ctrlKey;
  const other = isMac ? event.ctrlKey : event.metaKey;
  if (!primary || other || event.altKey) return undefined;
  return zoomKeys[event.key];
}

const keyNames: Record<string, string> = {
  space: "Space",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  "[": "BracketLeft",
  "]": "BracketRight",
  "-": "Minus",
  "=": "Equal",
  "`": "Backquote",
  enter: "Enter",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
};
const modifierNames: Record<string, string> = {
  meta: "Cmd",
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
};

/** Converts a stored binding such as `meta+shift+b` to a menu accelerator,
 * or `undefined` when the key has no accelerator name. */
export function menuAccelerator(binding: string): string | undefined {
  const parts = binding.toLowerCase().split("+").filter(Boolean);
  const key = parts.pop();
  if (!key) return undefined;
  const name =
    keyNames[key] ??
    (/^([a-z0-9]|f\d{1,2})$/.test(key) ? key.toUpperCase() : undefined);
  if (!name || parts.some((part) => !modifierNames[part])) return undefined;
  return [...parts.map((part) => modifierNames[part]), name].join("+");
}

/** Builds the macOS menu bar. Accelerators follow the user's shortcuts, so a
 * menu item and its keyboard shortcut always run the same command. */
export async function installMacMenu(
  shortcuts: Shortcuts,
  run: (command: MenuCommand) => void,
): Promise<Menu> {
  const item = (text: string, command: MenuCommand, binding?: string) =>
    MenuItem.new({
      id: command,
      text,
      accelerator: binding ? menuAccelerator(binding) : undefined,
      action: () => run(command),
    });
  const separator = () => PredefinedMenuItem.new({ item: "Separator" });

  const app = await Submenu.new({
    text: "Margin",
    items: [
      await PredefinedMenuItem.new({ item: { About: null } }),
      await separator(),
      await item("Settings…", "settings", "meta+,"),
      await separator(),
      await PredefinedMenuItem.new({ item: "Services" }),
      await separator(),
      await PredefinedMenuItem.new({ item: "Hide" }),
      await PredefinedMenuItem.new({ item: "HideOthers" }),
      await PredefinedMenuItem.new({ item: "ShowAll" }),
      await separator(),
      await PredefinedMenuItem.new({ item: "Quit" }),
    ],
  });
  const file = await Submenu.new({
    text: "File",
    items: [
      await item("New Note", "newNote", shortcuts.newNote),
      // The capture shortcut is global, so the menu must not claim it too.
      await item("Quick Capture", "quickCapture"),
      await item("Open Quickly…", "switcher", shortcuts.switcher),
      await separator(),
      await item("Save", "save", shortcuts.save),
      await item("Version History…", "history"),
      await PredefinedMenuItem.new({ item: "CloseWindow" }),
      await separator(),
      await item("Empty Trash…", "emptyTrash"),
      await item("Change Library…", "changeLibrary"),
    ],
  });
  const edit = await Submenu.new({
    text: "Edit",
    items: [
      await PredefinedMenuItem.new({ item: "Undo" }),
      await PredefinedMenuItem.new({ item: "Redo" }),
      await separator(),
      await PredefinedMenuItem.new({ item: "Cut" }),
      await PredefinedMenuItem.new({ item: "Copy" }),
      await PredefinedMenuItem.new({ item: "Paste" }),
      await PredefinedMenuItem.new({ item: "SelectAll" }),
      await separator(),
      await item("Find in Notes", "search", shortcuts.search),
    ],
  });
  const view = await Submenu.new({
    text: "View",
    items: [
      await item("Editor", "editMode"),
      await item("Split", "splitMode"),
      await item("Preview", "previewMode"),
      await item("Switch Editor and Preview", "view", shortcuts.view),
      await separator(),
      await item("Toggle Sidebar", "sidebar", shortcuts.sidebar),
      await item("Toggle Outline", "outline", shortcuts.outline),
      await separator(),
      await item("Actual Size", "zoomReset", "meta+0"),
      await item("Zoom In", "zoomIn", "meta+="),
      await item("Zoom Out", "zoomOut", "meta+-"),
      await separator(),
      await PredefinedMenuItem.new({ item: "Fullscreen" }),
    ],
  });
  const windowMenu = await Submenu.new({
    text: "Window",
    items: [
      await PredefinedMenuItem.new({ item: "Minimize" }),
      await PredefinedMenuItem.new({ item: "Maximize" }),
      await separator(),
      await PredefinedMenuItem.new({ item: "BringAllToFront" }),
    ],
  });
  const menu = await Menu.new({ items: [app, file, edit, view, windowMenu] });
  await menu.setAsAppMenu();
  await windowMenu.setAsWindowsMenuForNSApp();
  return menu;
}
