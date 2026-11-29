import { useEffect, useRef, useState, type PointerEvent } from "react";

export type SheetDirection = "auto" | "rtl" | "ltr";
export type SheetLayout = {
  direction: SheetDirection;
  widths: number[];
  heights: Record<string, number>;
};

const defaults: SheetLayout = { direction: "auto", widths: [], heights: {} };

export function useResourceSheetLayout(itemId: string) {
  const key = "taqdiri:resource-sheet:v1:" + itemId;
  const [layout, setLayout] = useState(defaults);

  useEffect(() => {
    let restored = defaults;
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (saved && ["auto", "rtl", "ltr"].includes(saved.direction) &&
          Array.isArray(saved.widths) && [0, 9].includes(saved.widths.length) &&
          saved.widths.every((w: number) => Number.isFinite(w) && w > 0) &&
          saved.heights && typeof saved.heights === "object" &&
          Object.values(saved.heights).every(h => typeof h === "number" && Number.isFinite(h) && h > 0)) {
        restored = saved;
      }
    } catch { /* Storage can be unavailable. */ }
    setLayout(restored);
  }, [key]);

  function change(next: SheetLayout, persist: boolean) {
    setLayout(next);
    if (persist) {
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Session-only layout. */ }
    }
  }
  return { layout, change };
}

export function SheetResizeHandle({ axis, label, min, onResize }: {
  axis: "row" | "column";
  label: string;
  min: number;
  onResize: (pixels: number, finished: boolean) => void;
}) {
  const drag = useRef<{ id: number; start: number; size: number; sign: number } | null>(null);
  const horizontal = axis === "column";
  function measure(handle: HTMLElement) {
    const cell = handle.closest(horizontal ? "th" : "tr")!;
    return Math.round(horizontal ? cell.getBoundingClientRect().width : cell.getBoundingClientRect().height);
  }
  function resize(event: PointerEvent<HTMLSpanElement>, finished: boolean) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const delta = (horizontal ? event.clientX : event.clientY) - current.start;
    onResize(Math.max(min, current.size + current.sign * Math.round(delta)), finished);
    if (finished) drag.current = null;
  }

  return <span role="button" tabIndex={0} title={label} aria-label={label}
    className={"absolute z-10 touch-none select-none hover:bg-primary/55 focus-visible:bg-primary " +
      (horizontal ? "end-0 inset-y-0 w-2 cursor-col-resize border-e border-border" :
        "bottom-0 inset-x-0 h-1.5 cursor-row-resize border-b border-border")}
    onPointerDown={e => {
      if (e.button !== 0 || drag.current) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, start: horizontal ? e.clientX : e.clientY, size: measure(e.currentTarget),
        sign: horizontal && e.currentTarget.closest("table")?.dir === "rtl" ? -1 : 1 };
    }}
    onPointerMove={e => resize(e, false)}
    onPointerUp={e => resize(e, true)}
    onPointerCancel={() => {
      if (drag.current) onResize(drag.current.size, true);
      drag.current = null;
    }}
    onKeyDown={e => {
      const keys = horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      const index = keys.indexOf(e.key);
      if (index < 0) return;
      e.preventDefault();
      const sign = horizontal && e.currentTarget.closest("table")?.dir === "rtl" ? -1 : 1;
      onResize(Math.max(min, measure(e.currentTarget) + sign * (index ? 1 : -1) * (e.shiftKey ? 10 : 1)), true);
    }}
  />;
}
