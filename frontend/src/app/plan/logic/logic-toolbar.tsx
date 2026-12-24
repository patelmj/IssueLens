"use client";

import type { Ref } from "react";
import type { LogicPayload } from "./logic-types";
import { isCounted, type ViewToggles } from "./logic-view";
import type { Zoom } from "./zoom";

function Toggle({
  label,
  pressed,
  testId,
  title,
  onToggle,
  disabled,
  ref,
}: {
  label: string;
  pressed: boolean;
  testId: string;
  title: string;
  onToggle: () => void;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={pressed}
      data-testid={testId}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      className={`rounded-lg border px-2.5 py-1.5 transition-all duration-150 disabled:opacity-50 ${
        pressed
          ? "border-transparent bg-(--accent-tint) font-medium text-(--color-primary)"
          : "border-(--color-border) bg-(--color-surface) text-(--color-text-muted) hover:text-(--color-text)"
      }`}
    >
      {label}
    </button>
  );
}

const ZOOMS: { zoom: Zoom; label: string; title: string }[] = [
  { zoom: "all", label: "Fit all", title: "Show the whole graph" },
  { zoom: "width", label: "Fit width", title: "Fit every step across the window" },
  { zoom: "actual", label: "100%", title: "Actual size" },
];

/** The counts, what the graph includes, and how much of the window it takes. */
export function LogicToolbar({
  graph,
  unshownReady,
  toggles,
  onToggle,
  full,
  fullDisabled,
  fullButton,
  onToggleFull,
  zoom,
  onZoom,
}: {
  graph: LogicPayload;
  /** Ready issues counted here that are out of sight, in the Unblocked list. */
  unshownReady: number;
  toggles: ViewToggles;
  onToggle: (name: keyof ViewToggles) => void;
  full: boolean;
  fullDisabled: boolean;
  fullButton: Ref<HTMLButtonElement>;
  onToggleFull: () => void;
  zoom: Zoom;
  onZoom: (zoom: Zoom) => void;
}) {
  const count = (state: string) =>
    graph.nodes.filter((n) => isCounted(n) && n.state === state).length;
  const implied = graph.ties.filter((tie) => tie.implied).length;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span data-testid="logic-summary">
        <span className="text-(--type-question)">
          {count("ready")} ready
          {unshownReady ? ` (${unshownReady} unblocked, not shown)` : ""}
        </span>
        {" · "}
        {count("blocked")} waiting
        {" · "}
        {count("standalone")} standalone
        {count("loop") ? (
          <span className="text-(--color-danger)"> · {count("loop")} in a loop</span>
        ) : null}
      </span>
      {graph.longest_chain.length > 1 ? (
        <span className="text-(--color-primary)" data-testid="logic-longest">
          Longest chain: {graph.longest_chain.length} issues
        </span>
      ) : null}
      <div className="grow" />
      <Toggle
        label="Finished"
        testId="toggle-done"
        title="Show closed issues that were blocking open ones"
        pressed={toggles.showDone}
        onToggle={() => onToggle("showDone")}
      />
      <Toggle
        label={`Implied (${implied})`}
        testId="toggle-implied"
        title="Show ties already covered by a longer path"
        pressed={toggles.showImplied}
        onToggle={() => onToggle("showImplied")}
      />
      <Toggle
        label={`Sub-issues (${graph.parents.length})`}
        testId="toggle-subissues"
        title="Show dotted lines from sub-issues to their parent"
        pressed={toggles.showSubIssues}
        onToggle={() => onToggle("showSubIssues")}
      />
      {full ? (
        <div role="group" aria-label="Zoom" className="flex gap-1">
          {ZOOMS.map((option) => (
            <Toggle
              key={option.zoom}
              label={option.label}
              testId={`zoom-${option.zoom === "actual" ? "100" : option.zoom}`}
              title={option.title}
              pressed={zoom === option.zoom}
              onToggle={() => onZoom(option.zoom)}
            />
          ))}
        </div>
      ) : null}
      <Toggle
        ref={fullButton}
        label={full ? "Exit full view" : "Full view"}
        testId="toggle-full"
        title={full ? "Back to the page (Escape)" : "Let the graph cover the window"}
        pressed={full}
        disabled={fullDisabled}
        onToggle={onToggleFull}
      />
    </div>
  );
}
