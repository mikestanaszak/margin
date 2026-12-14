import { useLayoutEffect } from "react";

/**
 * Widens the sidebar when a folder or note name in it is cut off. It only
 * grows, and `resize` keeps the width within the pane's bounds.
 */
export function useFitSidebarToNames(
  width: number,
  resize: (width: number) => void,
  contents: unknown[],
) {
  useLayoutEffect(() => {
    const names = document.querySelectorAll<HTMLElement>(
      ".sidebar nav :is(.folder-name, .nr-note-title)",
    );
    let overflow = 0;
    for (const name of names)
      overflow = Math.max(overflow, name.scrollWidth - name.clientWidth);
    if (overflow > 0) resize(width + overflow + 2);
    // Only content changes refit; a manual resize is left alone.
  }, contents);
}
