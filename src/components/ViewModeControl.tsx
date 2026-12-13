import "./view-layout.css";

export type ViewMode = "edit" | "split" | "preview";

const modes: ReadonlyArray<{ value: ViewMode; label: string }> = [
  { value: "edit", label: "Edit" },
  { value: "split", label: "Split" },
  { value: "preview", label: "Preview" },
];

export function ViewModeControl({
  mode,
  onChange,
  hotkeyHint,
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
  /** Shortcut shown alongside Preview, such as "Ctrl+E" or "⌘E". */
  hotkeyHint: string;
}) {
  return (
    <div className="nr-view-mode" role="group" aria-label="View mode">
      {modes.map((item) => {
        const shortcut = item.value === "preview" ? hotkeyHint : undefined;
        return (
          <button
            key={item.value}
            type="button"
            className="nr-view-mode__button"
            aria-label={`${item.label} view${shortcut ? ` (${shortcut})` : ""}`}
            aria-pressed={mode === item.value}
            title={shortcut ? `${item.label} (${shortcut})` : undefined}
            onClick={() => onChange(item.value)}
          >
            <span>{item.label}</span>
            {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
