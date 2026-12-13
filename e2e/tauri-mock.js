// Stands in for the Tauri runtime so the real web UI can run in a browser.
// Notes live in memory; tests drive them through `window.marginTest`.
(() => {
  const library = "/library";
  const notes = new Map();
  let revisionCounter = 0;
  const callbacks = new Map();
  let nextCallback = 1;

  const titleOf = (body) => /^#\s+(.+)$/m.exec(body)?.[1].trim() ?? "Untitled";
  const store = (path, body) => {
    const note = {
      id: path,
      path,
      title: titleOf(body),
      tags: [],
      body,
      updated: Math.floor(Date.now() / 1000),
      revision: `r${++revisionCounter}`,
    };
    notes.set(path, note);
    return { ...note };
  };
  const summary = ({ id, path, title, tags, updated, body }) => ({
    id, path, title, tags, updated, excerpt: body.slice(0, 80), folder: "",
  });
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const test = (window.marginTest = {
    saveDelayMs: 0,
    saves: 0,
    note: (title) => [...notes.values()].find((note) => note.title === title),
    write: (path, body) => store(path, body),
  });
  test.write(`${library}/Ideas.md`, "# Ideas\n");
  test.write(`${library}/Welcome.md`, "# Welcome\n\nStart writing.\n");

  const commands = {
    load_selected_library: () => library,
    take_opened_markdown_files: () => [],
    load_library_snapshot: () => ({
      notes: [...notes.values()].map(summary),
      folders: [],
      trash: [],
      warnings: [],
    }),
    read_note: ({ path }) => {
      const note = notes.get(path);
      if (!note) throw new Error("Note not found");
      return { ...note };
    },
    create_note: () => store(`${library}/Untitled ${revisionCounter + 1}.md`, "# Untitled\n\n"),
    save_note: async ({ note }) => {
      const disk = notes.get(note.path);
      if (disk && disk.revision !== note.revision)
        return { status: "conflict", disk: { ...disk } };
      // The file lands on disk before the command reports back, as it does natively.
      const saved = store(note.path, note.body);
      test.saves += 1;
      await delay(test.saveDelayMs);
      return { status: "saved", note: saved };
    },
    list_note_versions: () => [{ id: "1765600000000.md", saved: 1765600000000 }],
    read_note_version: () => "# Welcome\n\nAn earlier draft.\n",
    snapshot_note: () => null,
    search_library: () => [],
    find_backlinks: () => [],
    "plugin:event|listen": () => nextCallback++,
    "plugin:updater|check": () => null,
  };

  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    transformCallback: (callback) => {
      const id = nextCallback++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    convertFileSrc: (path) => `asset://localhost${path}`,
    invoke: async (command, args = {}) => (commands[command] ?? (() => null))(args),
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
})();
