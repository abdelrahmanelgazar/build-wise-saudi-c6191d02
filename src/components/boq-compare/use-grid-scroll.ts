import { useEffect, useRef, type RefObject } from "react";

// TanStack Router tracks every document scroll target until navigation.
// These temporary grids manage their own scroll positions and can be closed
// repeatedly on the same route. Handle only their events before document capture.
export function useGridScroll(ref: RefObject<HTMLDivElement | null>, onScroll: () => void) {
  const callback = useRef(onScroll);
  useEffect(() => { callback.current = onScroll; }, [onScroll]);
  useEffect(() => {
    const handle = (event: Event) => {
      if (event.target !== ref.current) return;
      event.stopPropagation();
      callback.current();
    };
    window.addEventListener("scroll", handle, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", handle, true);
  }, [ref]);
}
