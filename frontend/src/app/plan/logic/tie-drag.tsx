"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Point } from "./logic-layout";

/** A tie being dragged, in viewport coordinates. */
export type Wire = { from: number; start: Point; end: Point; over: number | null };

/** The issue under a viewport point: any element carrying data-logic-node. */
function issueAt({ x, y }: Point): number | null {
  const target = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-logic-node]");
  return target ? Number(target.dataset.logicNode) : null;
}

export function useTieDrag(onConnect: (from: number, to: number) => void, disabled: boolean) {
  const [wire, setWire] = useState<Wire | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const startDrag = (e: ReactPointerEvent<HTMLElement>, from: number) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const port = e.currentTarget;
    // Keeps the click that follows the release on the dot, not on the canvas.
    port.setPointerCapture(e.pointerId);
    stop.current?.();

    let pointer = { x: e.clientX, y: e.clientY };
    const draw = () => {
      const box = port.getBoundingClientRect();
      const over = issueAt(pointer);
      setWire({
        from,
        start: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
        end: pointer,
        over: over === from ? null : over,
      });
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", cancelOnEscape, true);
      window.removeEventListener("scroll", draw, true);
      stop.current = null;
      setWire(null);
    };
    // A second finger or pen must not steer, finish or cancel this drag.
    const pointerId = e.pointerId;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      // No button held means the release happened where we could not see it.
      if (event.buttons === 0) return end();
      pointer = { x: event.clientX, y: event.clientY };
      draw();
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) end();
    };
    const release = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      end();
      const over = issueAt({ x: event.clientX, y: event.clientY });
      if (over != null && over !== from) onConnect(from, over);
    };
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    // In the capture phase, so that it gets Escape before anything that closes.
    window.addEventListener("keydown", cancelOnEscape, true);
    window.addEventListener("scroll", draw, true);
    stop.current = end;
    draw();
  };

  return { wire, startDrag };
}

export function TieWire({ wire }: { wire: Wire }) {
  return (
    <svg
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
      data-testid="tie-wire"
      aria-hidden
    >
      <line
        x1={wire.start.x}
        y1={wire.start.y}
        x2={wire.end.x}
        y2={wire.end.y}
        stroke="var(--color-primary)"
        strokeWidth={2}
        strokeDasharray="5 4"
      />
    </svg>
  );
}

/** The dot you drag from. Its parent needs `group` and `relative` or `absolute`. */
export function TiePort({
  number,
  className,
  onPointerDown,
}: {
  number: number;
  className: string;
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
}) {
  return (
    <span
      title="Drag to the issue that has to wait for this one"
      data-testid={`port-${number}`}
      onPointerDown={onPointerDown}
      // Kept big enough to grab when the graph is shrunk.
      style={{ scale: "var(--port-scale, 1)" }}
      className={`absolute top-1/2 size-4 -translate-y-1/2 cursor-crosshair touch-none rounded-full border-2 border-(--color-surface) bg-(--color-text-muted) opacity-40 transition-all duration-150 group-hover:bg-(--color-primary) group-hover:opacity-100 ${className}`}
    />
  );
}
