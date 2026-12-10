export type Theme = "system" | "light" | "dark";
export type Palette = "ink" | "mint" | "linen" | "paper";
export type Appearance = { theme: Theme; palette: Palette };

export const themeStorageKey = "markdown-notes.theme";
export const paletteStorageKey = "margin.palette";

export const paletteOptions = [
  { id: "ink", label: "Ink" },
  { id: "mint", label: "Mint" },
  { id: "linen", label: "Linen" },
  { id: "paper", label: "Paper" },
] satisfies { id: Palette; label: string }[];

export function loadTheme(value: string | null): Theme {
  return value === "light" || value === "dark" || value === "system"
    ? value
    : "system";
}

export function loadPalette(value: string | null): Palette {
  return paletteOptions.find((option) => option.id === value)?.id ?? "mint";
}

export function applyAppearance({ theme, palette }: Appearance) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.palette = palette;
}

export function storeAppearance(preferences: Appearance) {
  localStorage.setItem(themeStorageKey, preferences.theme);
  localStorage.setItem(paletteStorageKey, preferences.palette);
}

export function applyStoredAppearance(): Appearance {
  const preferences = {
    theme: loadTheme(localStorage.getItem(themeStorageKey)),
    palette: loadPalette(localStorage.getItem(paletteStorageKey)),
  };
  applyAppearance(preferences);
  return preferences;
}
