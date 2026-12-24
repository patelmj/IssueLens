"use client";

import type { CSSProperties, PointerEvent, ReactNode } from "react";
import {
  columnX,
  HEADER_HEIGHT,
  NODE_HEIGHT,
  NODE_WIDTH,
  type LogicLayout,
  type Point,
} from "./logic-layout";
import { arrowPath, hitPath } from "./logic-path";
import { nodeRef, nodeStatus, tieKey, type LogicNode, type LogicTie } from "./logic-types";
import { TiePort } from "./tie-drag";

const NODE_TONE: Record<LogicNode["state"], string> = {
  ready: "border-(--type-question)",
  standalone: "border-(--type-question)",
  blocked: "border-(--color-border)",
  loop: "border-(--color-danger)",
  done: "border-(--color-border) border-dashed",
  external: "border-(--color-border)",
};

const STATUS_TONE: Record<LogicNode["state"], string> = {
  ready: "text-(--type-question)",
  standalone: "text-(--type-question)",
  blocked: "text-(--color-text-muted)",
  loop: "text-(--color-danger)",
  done: "text-(--color-text-muted)",
  external: "text-(--color-text-muted)",
};

type Tone = "muted" | "chain" | "loop";

const STROKE: Record<Tone, string> = {
  muted: "var(--color-text-muted)",
  chain: "var(--color-primary)",
  loop: "var(--color-danger)",
};

/** The visible line of an arrow. */
function TieLine({
  line,
  selected,
  cased,
}: {
  line: { key: string; tone: Tone; inferred: boolean; path: string };
  selected: boolean;
  /** Break up whatever is under a dashed line, so that its gaps stay gaps. */
  cased: boolean;
}) {
  const width = selected ? 3 : line.tone === "muted" ? 1.25 : 2.25;
  return (
    <>
      {cased && line.inferred ? (
        <path
          data-casing={line.key}
          d={line.path}
          fill="none"
          stroke="var(--color-surface)"
          strokeWidth={width}
        />
      ) : null}
      <path
        data-line={line.key}
        d={line.path}
        fill="none"
        stroke={STROKE[line.tone]}
        strokeWidth={width}
        strokeOpacity={line.tone === "muted" ? 0.7 : 1}
        strokeDasharray={line.inferred ? "6 3" : undefined}
        markerEnd={`url(#logic-arrow-${line.tone})`}
      />
    </>
  );
}

export function LogicCanvas({
  nodes,
  ties,
  subIssues,
  layout,
  chainKeys,
  focus,
  matches,
  selectedId,
  selectedTie,
  onSelectNode,
  onSelectTie,
  dropTarget,
  onStartDrag,
  scale = 1,
  children,
}: {
  nodes: LogicNode[];
  ties: LogicTie[];
  subIssues: { parent_id: number; child_id: number }[];
  layout: LogicLayout;
  /** tieKey()s on the longest chain. */
  chainKeys: Set<string>;
  /** Issues to keep bright, or null when nothing is selected. */
  focus: Set<number> | null;
  matches: (node: LogicNode) => boolean;
  selectedId: number | null;
  selectedTie: string | null;
  onSelectNode: (id: number | null) => void;
  /** `click` is where the pointer was, in the window; absent from the keyboard. */
  onSelectTie: (tie: LogicTie, click?: Point) => void;
  /** The issue a dragged tie is over. */
  dropTarget: number | null;
  onStartDrag: (e: PointerEvent<HTMLElement>, from: number) => void;
  /** How far the canvas is shrunk on screen; targets and outlines make up for it. */
  scale?: number;
  /** Popover anchored in canvas coordinates. */
  children?: ReactNode;
}) {
  const { positions, routes, width, height, columns } = layout;
  const byId = new Map(nodes.map((node) => [node.issue_id, node]));

  const lines = ties.flatMap((tie) => {
    const from = positions.get(tie.blocker_id);
    const to = positions.get(tie.blocked_id);
    const blocker = byId.get(tie.blocker_id);
    const blocked = byId.get(tie.blocked_id);
    if (!from || !to || !blocker || !blocked) return [];
    const key = tieKey(tie.blocker_id, tie.blocked_id);
    const route = routes.get(key);
    const tone: Tone = tie.loop ? "loop" : chainKeys.has(key) ? "chain" : "muted";
    const dim = focus !== null && !(focus.has(tie.blocker_id) && focus.has(tie.blocked_id));
    const inferred = tie.sources.length === 1 && tie.sources[0] === "text";
    const path = arrowPath(from, to, route);
    const hit = hitPath(from, to, route);
    return [{ tie, key, tone, dim, inferred, path, hit, blocker, blocked }];
  });
  // Arrows share trunks, so the lines that must stand out are painted last, and
  // the faded ones fade as one group: overlapping lines would otherwise add up.
  // Within a rank dashed lines go last, so that a solid one cannot cover them.
  const rank = (line: (typeof lines)[number]) =>
    line.key === selectedTie ? 4 : (line.tone === "muted" ? 0 : 2) + (line.inferred ? 1 : 0);
  const faded = lines.filter((line) => line.dim);
  const shown = lines.filter((line) => !line.dim).sort((a, b) => rank(a) - rank(b));

  return (
    <div
      className="relative"
      style={{ width, height, "--port-scale": Math.max(1, Math.min(2, 0.6 / scale)) } as CSSProperties}
      data-testid="logic-canvas"
      onClick={(e) => {
        if (e.target === e.currentTarget) onSelectNode(null);
      }}
    >
      {Array.from({ length: columns }, (_, column) => (
        <div
          key={column}
          className="pointer-events-none absolute top-2 text-[10px] font-semibold tracking-[0.08em] text-(--color-text-muted) uppercase"
          style={{ left: columnX(column), height: HEADER_HEIGHT }}
        >
          Step {column + 1}
        </div>
      ))}

      <svg
        width={width}
        height={height}
        className="pointer-events-none absolute inset-0 overflow-visible"
      >
        <defs>
          {[
            ["muted", "var(--color-text-muted)"],
            ["chain", "var(--color-primary)"],
            ["loop", "var(--color-danger)"],
          ].map(([name, color]) => (
            <marker
              key={name}
              id={`logic-arrow-${name}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={color} />
            </marker>
          ))}
        </defs>

        {subIssues.map(({ parent_id, child_id }) => {
          const from = positions.get(child_id);
          const to = positions.get(parent_id);
          if (!from || !to) return null;
          const route = routes.get(tieKey(child_id, parent_id));
          return (
            <path
              key={`sub-${child_id}`}
              data-testid={`subissue-${child_id}`}
              d={arrowPath(from, to, route)}
              fill="none"
              stroke="var(--color-text-muted)"
              strokeOpacity={0.5}
              strokeDasharray="2 4"
            />
          );
        })}

        {[
          { testId: "lines-faded", opacity: 0.12, group: faded },
          { testId: "lines-shown", opacity: 1, group: shown },
        ].map(({ testId, opacity, group }) => (
          <g key={testId} data-testid={testId} opacity={opacity}>
            {group.map((line) => (
              <TieLine
                key={line.key}
                line={line}
                selected={selectedTie === line.key}
                cased={testId === "lines-shown"}
              />
            ))}
          </g>
        ))}

        {lines.map((line) => {
          const select = (click?: Point) => onSelectTie(line.tie, click);
          return (
            <g key={line.key} className="group">
              {/* Redrawn on focus, above the other lines and at full strength. */}
              <g
                className="opacity-0 group-has-focus-visible:opacity-100"
                data-testid={`tie-focus-${line.key}`}
              >
                <path
                  d={line.path}
                  fill="none"
                  stroke="var(--color-primary)"
                  strokeWidth={Math.min(9 / scale, 24)}
                  strokeOpacity={0.35}
                />
                <TieLine line={line} selected={selectedTie === line.key} cased />
              </g>
              <path
                d={line.hit}
                fill="none"
                stroke="transparent"
                // No wider than the gap between lanes, or neighbours would swallow it.
                strokeWidth={Math.min(14 / scale, 16)}
                className="pointer-events-auto cursor-pointer outline-none"
                style={{ pointerEvents: "stroke" }}
                role="button"
                tabIndex={0}
                aria-label={`${nodeRef(line.blocker)} blocks ${nodeRef(line.blocked)}`}
                data-testid={`tie-${line.key}`}
                data-tone={line.tone}
                // A click without a button count comes from assistive technology.
                onClick={(e) => select(e.detail ? { x: e.clientX, y: e.clientY } : undefined)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  select();
                }}
              />
            </g>
          );
        })}
      </svg>

      {nodes.map((node) => {
        const at = positions.get(node.issue_id);
        if (!at) return null;
        const dim = (focus && !focus.has(node.issue_id)) || !matches(node);
        const selected = selectedId === node.issue_id;
        const target = dropTarget === node.issue_id;
        return (
          <div
            key={node.issue_id}
            data-logic-node={node.issue_id}
            className={`group absolute transition-opacity duration-150 ${dim ? "opacity-25" : ""}`}
            style={{ left: at.x, top: at.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
          >
            <button
              type="button"
              data-testid={`node-${node.number}`}
              data-state={node.state}
              data-dim={dim ? "true" : undefined}
              aria-pressed={selected}
              title={`${nodeRef(node)} ${node.title}`}
              onClick={() => onSelectNode(selected ? null : node.issue_id)}
              style={scale < 1 ? { outlineWidth: 2 / scale } : undefined}
              className={`${
                scale < 1
                  ? "focus-visible:outline-solid focus-visible:outline-(--color-primary)"
                  : ""
              } flex h-full w-full flex-col justify-between rounded-[10px] border border-l-[3px] px-2.5 py-1.5 text-left shadow-(--shadow-card) transition-all duration-150 ${NODE_TONE[node.state]} ${
                selected || target
                  ? "bg-(--flash) outline-2 outline-(--color-primary)"
                  : "bg-(--color-surface)"
              }`}
            >
              <span className="line-clamp-2 text-xs leading-tight">
                <span className="text-(--color-text-muted)">{nodeRef(node)}</span> {node.title}
              </span>
              <span className={`truncate text-[10px] ${STATUS_TONE[node.state]}`}>
                {node.is_pull_request ? "PR · " : ""}
                {nodeStatus(node)}
              </span>
            </button>
            <TiePort
              number={node.number}
              className="-right-2"
              onPointerDown={(e) => onStartDrag(e, node.issue_id)}
            />
          </div>
        );
      })}

      {children}
    </div>
  );
}
