"use client";

import type { PointerEvent } from "react";
import { card } from "../../../lib/ui";
import { nodeRef, type LogicNode } from "./logic-types";
import { TiePort } from "./tie-drag";

/** A card of issues that have no place in the graph. Each can be dragged and dropped on. */
export function IssueList({
  title,
  label,
  subtitle,
  testId,
  nodes,
  selectedId,
  dropTarget,
  onSelect,
  onStartDrag,
}: {
  title: string;
  label: string;
  subtitle: string;
  /** Prefix of the list's and the rows' test ids. */
  testId: string;
  nodes: LogicNode[];
  selectedId: number | null;
  dropTarget: number | null;
  onSelect: (id: number | null) => void;
  onStartDrag: (e: PointerEvent<HTMLElement>, from: number) => void;
}) {
  return (
    <section className={`${card} p-3`} aria-label={label}>
      <div className="flex items-baseline gap-2 pb-2">
        <h2 className="font-semibold">{title}</h2>
        <span className="text-(--color-text-muted)">
          {subtitle} ({nodes.length})
        </span>
      </div>
      <ul
        className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1.5"
        data-testid={`${testId}-list`}
      >
        {nodes.map((node) => (
          <li key={node.issue_id} data-logic-node={node.issue_id} className="group relative">
            <button
              type="button"
              data-testid={`${testId}-${node.number}`}
              aria-pressed={selectedId === node.issue_id}
              title={node.title}
              onClick={() => onSelect(selectedId === node.issue_id ? null : node.issue_id)}
              className={`w-full truncate rounded-lg border border-(--color-border) py-1.5 pr-7 pl-2.5 text-left transition-all duration-150 hover:bg-(--accent-tint) ${
                dropTarget === node.issue_id
                  ? "bg-(--flash) outline-2 outline-(--color-primary)"
                  : selectedId === node.issue_id
                    ? "bg-(--accent-tint)"
                    : ""
              }`}
            >
              <span className="text-(--color-text-muted)">{nodeRef(node)}</span> {node.title}
            </button>
            <TiePort
              number={node.number}
              className="right-1.5"
              onPointerDown={(e) => onStartDrag(e, node.issue_id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
