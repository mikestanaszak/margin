import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import "./view-layout.css";

const DIVIDER_WIDTH = 9;
const DEFAULT_RATIO = 0.5;

function validRatio(value: number) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULT_RATIO;
}

function readStoredRatio(key: string) {
  try {
    const stored = Number.parseFloat(localStorage.getItem(key) ?? "");
    return Number.isFinite(stored) ? validRatio(stored) : DEFAULT_RATIO;
  } catch {
    return DEFAULT_RATIO;
  }
}

/** A two-pane layout with a pointer- and keyboard-operable divider. */
export function ResizableSplit({
  left,
  right,
  minLeftWidth = 240,
  minRightWidth = 240,
  persistenceKey,
}: {
  left: ReactNode;
  right: ReactNode;
  minLeftWidth?: number;
  minRightWidth?: number;
  /** The ratio is restored from and saved to this localStorage key. */
  persistenceKey: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [ratio, setRatio] = useState(() => readStoredRatio(persistenceKey));

  const paneWidth = Math.max(0, availableWidth - DIVIDER_WIDTH);

  const clampRatio = useCallback(
    (nextRatio: number) => {
      if (paneWidth <= 0) return validRatio(nextRatio);

      const minimum = Math.min(1, minLeftWidth / paneWidth);
      const maximum = Math.max(0, 1 - minRightWidth / paneWidth);

      // The root's min-width normally makes this impossible. The fallback keeps
      // the handle stable while an ancestor is temporarily measuring the layout.
      if (minimum > maximum) return minLeftWidth / (minLeftWidth + minRightWidth || 1);
      return Math.min(maximum, Math.max(minimum, validRatio(nextRatio)));
    },
    [paneWidth, minLeftWidth, minRightWidth],
  );

  const effectiveRatio = clampRatio(ratio);

  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;

    const updateWidth = () => setAvailableWidth(element.getBoundingClientRect().width);
    updateWidth();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateWidth);
      return () => window.removeEventListener("resize", updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const commitRatio = useCallback(
    (nextRatio: number) => {
      const next = Math.round(clampRatio(nextRatio) * 1_000_000) / 1_000_000;
      setRatio(next);
      try {
        localStorage.setItem(persistenceKey, String(next));
      } catch {
        // Resizing should continue to work when storage is unavailable.
      }
    },
    [clampRatio, persistenceKey],
  );

  const ratioFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = rootRef.current?.getBoundingClientRect();
    if (!bounds || paneWidth <= 0) return effectiveRatio;
    const leftWidth = event.clientX - bounds.left - DIVIDER_WIDTH / 2;
    return leftWidth / paneWidth;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    commitRatio(ratioFromPointer(event));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    commitRatio(ratioFromPointer(event));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    let next: number | undefined;

    if (event.key === "ArrowLeft") next = effectiveRatio - step;
    if (event.key === "ArrowRight") next = effectiveRatio + step;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = 1;
    if (next === undefined) return;

    event.preventDefault();
    commitRatio(next);
  };

  const percentage = Math.round(effectiveRatio * 100);

  return (
    <div
      ref={rootRef}
      className="nr-resizable-split"
      style={{
        minWidth: minLeftWidth + minRightWidth + DIVIDER_WIDTH,
        gridTemplateColumns: `${effectiveRatio}fr ${DIVIDER_WIDTH}px ${1 - effectiveRatio}fr`,
      }}
    >
      <div
        className="nr-resizable-split__pane nr-resizable-split__pane--left"
        style={{ minWidth: minLeftWidth }}
      >
        {left}
      </div>
      <div
        className="nr-resizable-split__divider"
        role="separator"
        aria-label="Resize left and right panes"
        aria-orientation="vertical"
        aria-valuemin={Math.round(clampRatio(0) * 100)}
        aria-valuemax={Math.round(clampRatio(1) * 100)}
        aria-valuenow={percentage}
        aria-valuetext={`Left pane ${percentage} percent`}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      >
        <span aria-hidden="true" />
      </div>
      <div
        className="nr-resizable-split__pane nr-resizable-split__pane--right"
        style={{ minWidth: minRightWidth }}
      >
        {right}
      </div>
    </div>
  );
}
