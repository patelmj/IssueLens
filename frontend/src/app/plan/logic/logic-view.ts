import { layoutLogic } from "./logic-layout";
import type { LogicNode, LogicPayload } from "./logic-types";

export type ViewToggles = { showDone: boolean; showImplied: boolean; showSubIssues: boolean };

/** The summary counts this repository's issues, not others' and not pull requests. */
export const isCounted = (node: LogicNode) => !node.external_repo && !node.is_pull_request;

/** What the graph and the two lists under it show for the current toggles. */
export function buildView(
  graph: LogicPayload,
  { showDone, showImplied, showSubIssues }: ViewToggles,
) {
  const byId = new Map(graph.nodes.map((node) => [node.issue_id, node]));
  const visible = (id: number) => byId.has(id) && (showDone || byId.get(id)?.state !== "done");
  const ties = graph.ties.filter(
    (tie) => (showImplied || !tie.implied) && visible(tie.blocker_id) && visible(tie.blocked_id),
  );
  const subIssues = showSubIssues
    ? graph.parents.filter((p) => visible(p.parent_id) && visible(p.child_id))
    : [];
  const tieArrows = ties.map((tie) => ({ from: tie.blocker_id, to: tie.blocked_id }));
  const subArrows = subIssues.map((p) => ({ from: p.child_id, to: p.parent_id }));
  const arrows = [...tieArrows, ...subArrows];
  const joined = new Set(arrows.flatMap((arrow) => [arrow.from, arrow.to]));

  const open = graph.nodes.filter((node) => visible(node.issue_id));
  const standalone = open.filter(
    (node) => node.state === "standalone" && !joined.has(node.issue_id),
  );
  /** Waited on something, but all of it is finished and no arrow is left. */
  const unblocked = open.filter(
    (node) =>
      node.state === "ready" &&
      node.total_blockers > 0 &&
      node.open_blockers === 0 &&
      !joined.has(node.issue_id),
  );
  const listed = new Set([...standalone, ...unblocked].map((node) => node.issue_id));
  // With no arrow, nothing here says anything about another repository's issue.
  const inGraph = open.filter(
    (node) =>
      !listed.has(node.issue_id) && (node.state !== "external" || joined.has(node.issue_id)),
  );
  const layout = layoutLogic(
    inGraph.map((node) => node.issue_id),
    tieArrows,
    subArrows,
  );
  return { byId, ties, subIssues, inGraph, standalone, unblocked, arrows, layout };
}
