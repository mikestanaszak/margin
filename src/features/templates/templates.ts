export type NoteTemplate = { id: string; name: string; body: string };

export const templatesStorageKey = "margin.templates";

export const defaultTemplates: NoteTemplate[] = [
  {
    id: "daily",
    name: "Daily note",
    body: "# {{date}}\n\n## Priorities\n\n- [ ] \n\n## Notes\n\n",
  },
];

export function loadTemplates(): NoteTemplate[] {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(templatesStorageKey) || "[]",
    );
    return Array.isArray(saved) && saved.length ? saved : defaultTemplates;
  } catch {
    return defaultTemplates;
  }
}

/** The Daily template powers Today and Quick Capture. */
export function dailyTemplate(templates: NoteTemplate[]) {
  return (
    templates.find((item) => item.id === "daily") ||
    templates[0] ||
    defaultTemplates[0]
  );
}

export function todayTitle() {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function expandTemplate(template: NoteTemplate, date = todayTitle()) {
  return template.body
    .replace(/{{date}}/g, date)
    .replace(
      /{{time}}/g,
      new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date()),
    );
}
