"use client";

import { useRef, type ComponentProps, type ReactNode } from "react";
import { card } from "../../../lib/ui";
import { LogicCanvas } from "./logic-canvas";
import type { Point } from "./logic-layout";
import { POPOVER_HEIGHT, POPOVER_WIDTH } from "./tie-popover";
import type { LogicTie } from "./logic-types";
import { fitScale, placeInView, pointForClick, useInnerSize, type Zoom } from "./zoom";

type CanvasProps = Omit<
  ComponentProps<typeof LogicCanvas>,
  "children" | "scale" | "onSelectTie"
>;

/**
 * The graph's card: a scroll box in the page, or in full view the rest of the
 * window with the graph scaled into it. The canvas stays mounted either way.
 */
export function GraphStage({
  full,
  zoom,
  covered,
  canvas,
  onSelectTie,
  popover,
  empty,
  hint,
}: {
  full: boolean;
  zoom: Zoom;
  /** Width a panel hides on the right of the full view. */
  covered: number;
  canvas: CanvasProps;
  /** `at` is where on the canvas the popover should open, for a click. */
  onSelectTie: (tie: LogicTie, at?: Point) => void;
  /** An open popover: where it wants to be, and how to draw it there. */
  popover: { anchor: Point; render: (at: Point, scale: number) => ReactNode } | null;
  /** Shown instead of a graph with nothing in it. */
  empty: ReactNode;
  hint: ReactNode;
}) {
  const [measure, box] = useInnerSize(full);
  const board = useRef<HTMLDivElement>(null);
  const { layout } = canvas;
  const scale = full ? fitScale(zoom, layout, box) : 1;

  /** A click in the window, as the canvas point the popover should open at. */
  const openAt = (click: Point): Point | undefined => {
    const stage = board.current?.closest('[data-testid="logic-stage"]');
    if (!board.current || !stage) return undefined;
    // The canvas itself: in the page its wrapper is only as wide as the card.
    const canvasBox = board.current.firstElementChild!.getBoundingClientRect();
    const { left, top } = stage.getBoundingClientRect();
    let bounds = { left, top, right: left + stage.clientWidth, bottom: top + stage.clientHeight };
    if (!full) {
      // Inside the canvas, and inside the part of it that can be seen.
      bounds = {
        left: Math.max(bounds.left, canvasBox.left),
        top: Math.max(bounds.top, canvasBox.top),
        right: Math.min(bounds.right, canvasBox.right),
        bottom: Math.min(bounds.bottom, canvasBox.bottom, window.innerHeight),
      };
    }
    bounds.right -= full ? covered : 0;
    const panel = { width: POPOVER_WIDTH, height: POPOVER_HEIGHT };
    return pointForClick(click, panel, bounds, canvasBox, scale);
  };

  let drawn = layout;
  let at: Point | null = null;
  if (popover && full) {
    const panel = { width: POPOVER_WIDTH, height: POPOVER_HEIGHT };
    at = placeInView(popover.anchor, panel, layout, box, scale, covered);
  } else if (popover) {
    // In the page the canvas grows enough to hold the popover.
    const width = Math.max(layout.width, POPOVER_WIDTH);
    at = { x: Math.min(popover.anchor.x, width - POPOVER_WIDTH), y: popover.anchor.y };
    drawn = { ...layout, width, height: Math.max(layout.height, at.y + POPOVER_HEIGHT) };
  }

  return (
    <section
      className={`${card} overflow-hidden ${full ? "flex min-h-0 flex-1 flex-col" : ""}`}
      aria-label="Dependency graph"
    >
      {canvas.nodes.length ? (
        <div
          ref={measure}
          data-testid="logic-stage"
          className={
            full
              ? "flex min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]"
              : "max-h-[70vh] overflow-auto"
          }
        >
          <div
            className={full ? "m-auto shrink-0" : undefined}
            style={
              full ? { width: drawn.width * scale, height: drawn.height * scale } : undefined
            }
          >
            <div
              ref={board}
              style={
                full
                  ? {
                      width: drawn.width,
                      height: drawn.height,
                      transform: `scale(${scale})`,
                      transformOrigin: "0 0",
                    }
                  : undefined
              }
            >
              <LogicCanvas
                {...canvas}
                layout={drawn}
                scale={scale}
                onSelectTie={(tie, click) => onSelectTie(tie, click && openAt(click))}
              >
                {popover && at ? popover.render(at, scale) : null}
              </LogicCanvas>
            </div>
          </div>
        </div>
      ) : (
        <div className={full ? "m-auto" : undefined}>{empty}</div>
      )}
      <div className="border-t border-(--color-border) px-3 py-2 text-[11px] text-(--color-text-muted)">
        {hint}
      </div>
    </section>
  );
}
