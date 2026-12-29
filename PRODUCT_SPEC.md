# Margin — Features

## Available now

### Notes and libraries

- Local Markdown libraries: recursive indexing, external-file refresh, and normal UTF-8 `.md` files.
- Tags are read from YAML front matter, normalized by trimming duplicates case-insensitively, shown as read-only labels on note cards and in Quick Open, and included in ranked search. Tag editing and tag filtering are not included.
- First H1 is the note title; filenames stay aligned with titles. A note without an H1 is titled by its filename and keeps that filename when saved. When a title rename changes a filename, Margin repairs only unambiguous internal relative Markdown links (including percent-encoded and `<...>` targets, rewritten percent-encoded) and leaves external URLs, anchors, absolute paths, and unresolved links untouched. A title rename also rewrites `[[Old title]]` wiki links (keeping labels) when the old title named exactly one note.
- Notes can be created, duplicated, renamed, moved, trashed, restored, permanently deleted (one at a time, or all at once with Empty Trash), and revealed in Finder or File Explorer.
- Version history keeps earlier copies of each managed note in the app-data folder (never in the library): at most one copy per ten minutes of saving, identical copies skipped, 50 per note, following the note through renames. Version History… in the note menu (and File menu on macOS) previews and restores a copy; the replaced content is kept first.
- Folders can be created, nested, renamed by double-clicking their name, and moved to Trash. The inline plus button adds a subfolder.
- Selecting a parent folder groups notes by nested folders instead of flattening them.
- Favorites, All notes, Trash, folder counts, folder collapse state, and resizable navigation panes. The sidebar widens on its own (up to its maximum) when a folder or note name would be cut off.
- Search replaces the sidebar tree with matching notes while Quick Open searches the whole library. Both use the same native ranking: exact and prefix title matches lead filename/path, tag, and body matches, and an empty Quick Open shows recently updated notes.
- Library scans keep healthy notes available and show a concise warning count when a directory entry, note, UTF-8 document, or front matter cannot be interpreted safely.

### Editing and preview

- Preview is the default; Cmd/Ctrl+E switches between Preview and Edit, with Split view available. Opening another note preserves the current Edit, Split, or Preview mode.
- GitHub-flavored Markdown preview: headings, links, images, tasks, tables, blockquotes, and highlighted code blocks.
- The Markdown editor highlights headings, emphasis, links, inline code, quotes, and syntax markers using the active palette. Table and Image insertion sit in the note header beside the view switcher.
- Fenced code blocks have a keyboard-accessible Copy control with success and failure feedback.
- Mermaid code fences render as local diagrams in Preview, with light and dark themes and a visible source fallback for malformed diagrams.
- Preview tasks are clickable and save their completion state.
- Preview keeps bullets and numbers visible beside tasks, including nested lists. Checkboxes sit beside the first line; wrapped task text and long links stay aligned with the item text without overflowing the pane.
- Tables can be edited in place, with row/column insertion, deletion, and reordering.
- Internal Markdown and wiki links open the matching note. Resolved relative Markdown links and unambiguous wiki links share one backlink graph and populate the receiving note's Linked from list; external URLs, anchors, absolute paths, ambiguous targets, and unresolved targets do not. Web links open in the system browser. Clicking an unresolved `[[Title]]` link in Preview, or Cmd/Ctrl+clicking it in the editor, creates that note in the linking note's folder; Preview shows such links dimmed with a dashed underline.
- Inline code can be selected with a double-click.
- Typing after an opening triple-backtick suggests supported Highlight.js language names and common aliases without restricting custom identifiers.
- Enter accepts the highlighted code-language suggestion; Tab dismisses suggestions and indents. Cmd/Ctrl+A selects the complete active note without selecting the surrounding interface.
- Autosave preserves editor selection and scroll position, including when a title edit renames the file.
- The editor offers find and replace (Cmd/Ctrl+F), `[[` note-title suggestions, Cmd/Ctrl+Enter to toggle tasks, Cmd/Ctrl+click to follow links, automatic closing of code fences, and an optional sans-serif font.
- Preview sets notes in the system sans-serif face (SF Pro on macOS) on a centered 680px column, with Rounded (SF Pro Rounded) and Serif (New York) as alternatives in Settings > Appearance; the editor uses the same centered column.
- Cmd/Ctrl+Plus, Cmd/Ctrl+Minus, and Cmd/Ctrl+0 zoom the text in the editor and Preview in and out and back to actual size (also under View on macOS); the zoom level is remembered.
- Resizable heading outline with hierarchy, active-section tracking, synchronized scrolling, and a configurable shortcut. Choosing a heading scrolls Preview to it, or moves the editor to it in Edit view. Headings, tasks, tables, and the title ignore lines inside fenced code.
- Edit mode provides operating-system spell check and its native correction menu; Preview and read-only notes remain non-editable.

### Capture, import, and customization

- Global Quick Capture: Cmd+Option+Shift+Space on macOS; Ctrl+Alt+Shift+Space elsewhere by default.
- The dedicated Quick Capture window and in-app fallback share one lightweight composer, Markdown list continuation, keyboard behavior, status feedback, Daily template handling, and the saved theme and palette.
- Today opens or creates the current date’s note in the Daily folder.
- Template editor: create, rename, duplicate, delete, preview, and create a note from reusable Markdown templates. `{{date}}` and `{{time}}` variables are supported.
- Daily captures can be imported into a configured default note, another existing note, or a new note in any folder.
- Light, dark, and system appearance; system is the default. Ink, Mint, and Linen palettes are available independently of appearance, with Mint as the default.
- Margin uses one packaged green application icon on every platform; theme and palette changes do not change it.
- Images can be picked, dragged into the editor, or pasted. Margin copies each image into a sibling `<note>.assets` folder and inserts a relative Markdown image link. A successful note save removes unreferenced direct files from that note's companion folder and deletes the folder when it becomes empty. Encoded local references are decoded exactly once; ambiguous local destinations preserve the folder rather than risk deletion.
- Image companion folders stay out of the sidebar and folder menus. The Image action lives beside table insertion in the top edit formatting toolbar. Renaming a note moves its companion folder and rewrites that note's image paths.
- The Paper palette provides coordinated warm-tan light and dark appearances; code-fence language suggestions remain readable in every palette.
- Settings, grouped into General, Appearance, Editor, Shortcuts, and Capture panes, for library location, templates, update checks, theme and palette, hotkeys, Quick Capture destination, and supported code-block languages.

### Desktop and updates

- Native Tauri app for Windows, Apple Silicon macOS, and x64 Linux (`.deb` and AppImage releases).
- On macOS the window follows platform conventions: the traffic lights sit in a translucent, floating sidebar, the note header is the toolbar (title, save state, formatting, and the view switch), the interface uses the system fonts (SF Pro and SF Mono, with SF Pro Rounded and New York as Preview options), and choosing Light or Dark also switches the native window material. Other platforms get the same layout with an opaque sidebar. The menu bar has Margin, File, Edit, View, and Window menus whose shortcuts follow the user's keyboard settings, and dialogs open as sheets below the toolbar.
- The window has two panes: the sidebar and the note. The sidebar holds the search field, All notes, Today, Favorites, and Trash, and a library tree with notes nested under their folders; Favorites, Trash, and search results show as a list in place of the tree. Settings opens from the sidebar footer.
- Margin registers as an editor for `.md` and `.markdown` files. Files already
  inside the selected library open directly; files outside it can be opened as
  their original or imported as a copy into a chosen folder.
- Signed in-app updates, with daily automatic checks and manual checks in Settings. Automatic checks suppress a version the user skipped, while a manual check surfaces that version again for reconsideration. Choosing Update now downloads and installs without restarting; Restart Margin appears only after installation succeeds. Check, install, and restart failures keep clear feedback and a retry or close path.
- Published releases include a SHA-256 manifest. The manual Windows, macOS, and Linux installer scripts verify their selected package before modifying an installation. Manual packages are not currently Windows Authenticode-signed or Apple Developer ID-signed/notarized, so documentation does not claim operating-system publisher identity.
- GitHub release bodies are generated from the tagged version's `CHANGELOG.md` section after all platform packages are assembled.
- Packaged builds serve compiled assets with Tauri's embedded custom protocol and do not enable the optional localhost-server plugin. Development alone uses the configured Vite localhost server.
- Closing the main window hides Margin so global Quick Capture remains available. The tray menu provides Show Margin, Quick Capture, and Quit.
- Quit waits for pending managed-note saves. A conflict or save failure shows the main window with the draft and recovery state intact; if saving does not answer, discarding the draft requires explicit native confirmation and Cancel is the default.

## Planned

- Optional Git-aware library status and version history.
- Improved imports from popular Markdown exports.
- Optional graph views.
- Optional tag editing and tag-based library filtering.
- Optional synchronization while preserving portable Markdown files and local-first ownership.
- Optional AI-agent integrations for user-directed note drafting, summarizing, organizing, and appending work logs, with explicit per-action approval and no automatic access to a library.
