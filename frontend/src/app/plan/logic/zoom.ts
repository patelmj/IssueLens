import { useLayoutEffect, useState } from "react";
import type { Point } from "./logic-layout";

export type Zoom = "all" | "width" | "actual";
export type Size = { width: number; height: number };

/**
 * The inner size of the element given to the returned ref, kept up to date.
 * A new `mode` is measured before the screen is painted.
 */
export function useInnerSize(mode: boolean) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, mode]);
  return [setElement, size] as const;
}

/** How far to shrink the graph for a zoom choice. It is never enlarged. */
export function fitScale(zoom: Zoom, content: Size, box: Size | null): number {
  if (!box || zoom === "actual") return 1;
  const wide = box.width / content.width;
  const tall = zoom === "all" ? box.height / content.height : 1;
  // Rounded down, so that a rounding error cannot leave a scrollbar.
  return Math.floor(Math.min(1, wide, tall) * 10000) / 10000;
}

/**
 * Where to put a box of fixed screen size so it stays on a scaled, centred
 * graph or the empty room around it. `covered` is what a panel hides on the right.
 */
export function placeInView(
  at: Point,
  panel: Size,
  content: Size,
  box: Size | null,
  scale: number,
  covered = 0,
): Point {
  const clamp = (value: number, length: number, total: number, visible: number, cut: number) => {
    const spare = Math.max(0, (visible / scale - total) / 2);
    const last = total + spare - (length + cut) / scale;
    return Math.max(-spare, Math.min(value, last));
  };
  return {
    x: clamp(at.x, panel.width, content.width, box?.width ?? 0, covered),
    y: clamp(at.y, panel.height, content.height, box?.height ?? 0, 0),
  };
}

/**
 * The canvas point for a popover opened by a click: at the pointer, moved as far
 * as needed to stay inside `bounds` (all in window coordinates).
 */
export function pointForClick(
  click: Point,
  panel: Size,
  bounds: { left: number; top: number; right: number; bottom: number },
  canvas: { left: number; top: number },
  scale: number,
): Point {
  const x = Math.max(bounds.left, Math.min(click.x, bounds.right - panel.width));
  const y = Math.max(bounds.top, Math.min(click.y, bounds.bottom - panel.height));
  return { x: (x - canvas.left) / scale, y: (y - canvas.top) / scale };
}
