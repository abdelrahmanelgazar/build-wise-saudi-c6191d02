import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SheetResizeHandle, useResourceSheetLayout } from "@/components/price-analysis/sheet-resize";

describe("resource sheet sizing", () => {
  it.each([
    ["rtl", "column", -25, 125],
    ["ltr", "column", 25, 125],
    ["rtl", "column", 25, 75],
    ["ltr", "row", 25, 125],
    ["rtl", "row", 25, 125],
  ] as const)("resizes %s %s by %i", (direction, axis, delta, expected) => {
    const resize = vi.fn();
    const view = render(<table dir={direction}><thead><tr><th>
      <SheetResizeHandle label="Resize" axis={axis} min={36} onResize={resize} />
    </th></tr></thead></table>);
    const handle = view.getByRole("button");
    handle.setPointerCapture = vi.fn();
    vi.spyOn(handle.closest(axis === "column" ? "th" : "tr")!, "getBoundingClientRect")
      .mockReturnValue({ width: 100, height: 100 } as DOMRect);
    // MouseEvent provides pointer coordinates even in jsdom versions without PointerEvent.
    fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 50 }));
    for (const type of ["pointermove", "pointerup"]) {
      fireEvent(handle, new MouseEvent(type, { bubbles: true, clientX: 50 + delta, clientY: 50 + delta }));
    }
    expect(resize.mock.calls).toEqual([[expected, false], [expected, true]]);
    view.unmount();
  });

  it("restores committed sizes and direction for the selected item", () => {
    const entries = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => entries.set(k, v) });
    const hook = renderHook(({ id }) => useResourceSheetLayout(id), { initialProps: { id: "A" } });
    const saved = { direction: "rtl" as const, widths: Array(9).fill(100), heights: { r1: 70 } };
    act(() => hook.result.current.change(saved, true));
    hook.rerender({ id: "B" });
    expect(hook.result.current.layout.widths).toEqual([]);
    hook.rerender({ id: "A" });
    expect(hook.result.current.layout).toEqual(saved);
    vi.unstubAllGlobals();
  });
});
