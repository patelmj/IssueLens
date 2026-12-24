"use client";

import { useEffect, useRef, useState } from "react";
import { btn } from "../../../lib/ui";
import { nodeRef, type LogicNode, type LogicTie } from "./logic-types";

export type TieAction = "remove" | "link" | "unlink";

export const POPOVER_WIDTH = 256;
/** Room the popover needs below its anchor, so the scroll box can't clip it. */
export const POPOVER_HEIGHT = 260;

const SOURCE_TEXT: Record<LogicTie["sources"][number], string> = {
  github: "Linked on GitHub.",
  user: "Added in IssueLens.",
  text: "Read from an issue’s text:",
};

function sourceText(tie: LogicTie, source: LogicTie["sources"][number]): string {
  if (source !== "text" || !tie.mentioned_in) return SOURCE_TEXT[source];
  return `Read from ${tie.mentioned_in}’s text:`;
}

export function TiePopover({
  tie,
  blocker,
  blocked,
  at,
  scale,
  busy,
  onAction,
  onClose,
}: {
  tie: LogicTie;
  blocker: LogicNode;
  blocked: LogicNode;
  at: { x: number; y: number };
  /** How far the canvas is shrunk; the popover undoes it to stay readable. */
  scale: number;
  busy: boolean;
  onAction: (action: TieAction) => void;
  onClose: () => void;
}) {
  const onGitHub = tie.sources.includes("github");
  const githubAction: TieAction = onGitHub ? "unlink" : "link";
  /** The GitHub change being confirmed. A refresh can make it the wrong one. */
  const [confirming, setConfirming] = useState<TieAction | null>(null);
  if (confirming && confirming !== githubAction) setConfirming(null);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);
  // Buttons here unmount or disable when used; the dialog keeps the focus.
  const holdFocus = () => dialog.current?.focus();
  useEffect(() => {
    // The confirm step may have gone from under the focus.
    if (document.activeElement === document.body) dialog.current?.focus();
  }, [githubAction]);

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-label="Tie details"
      data-testid="tie-popover"
      className="absolute z-20 flex flex-col gap-2 rounded-[10px] border border-(--color-border) bg-(--color-surface) p-3 shadow-(--shadow-card)"
      style={{
        left: at.x,
        top: at.y,
        width: POPOVER_WIDTH,
        ...(scale < 1 && { transform: `scale(${1 / scale})`, transformOrigin: "0 0" }),
      }}
      onKeyDown={(e) => {
        // A drag in progress takes Escape first.
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="font-medium">
          {nodeRef(blocker)} comes before {nodeRef(blocked)}
        </span>
        <button
          type="button"
          aria-label="Close"
          className="text-(--color-text-muted) hover:text-(--color-text)"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {tie.loop ? (
        <span className="text-(--color-danger)">
          Part of a loop: these issues wait on each other.
        </span>
      ) : null}
      {tie.sources.map((source) => (
        <span key={source} className="text-(--color-text-muted)">
          {sourceText(tie, source)}
        </span>
      ))}
      {tie.excerpt ? (
        <q className="line-clamp-3 border-l-2 border-(--color-border) pl-2 text-(--color-text-muted)">
          {tie.excerpt}
        </q>
      ) : null}
      {confirming ? (
        <>
          <span>
            {onGitHub ? "Remove the link from" : "Add a “blocked by” link to"} {nodeRef(blocked)} on
            GitHub?
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className={btn}
              disabled={busy}
              data-testid="tie-github-confirm"
              onClick={() => {
                holdFocus();
                onAction(githubAction);
              }}
            >
              {busy ? "Working…" : "Confirm"}
            </button>
            <button
              type="button"
              autoFocus
              className={btn}
              disabled={busy}
              onClick={() => {
                holdFocus();
                setConfirming(null);
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            className={btn}
            data-testid="tie-github"
            onClick={() => setConfirming(githubAction)}
          >
            {onGitHub ? "Remove from GitHub" : "Add to GitHub"}
          </button>
          {onGitHub ? null : (
            <button
              type="button"
              className={btn}
              disabled={busy}
              data-testid="tie-remove"
              onClick={() => {
                holdFocus();
                onAction("remove");
              }}
            >
              Remove tie
            </button>
          )}
        </div>
      )}
    </div>
  );
}
