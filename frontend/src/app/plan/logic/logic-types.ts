/** "external": open in another repository, where what blocks it may not be known. */
export type NodeState = "done" | "loop" | "blocked" | "ready" | "standalone" | "external";

export type LogicNode = {
  issue_id: number;
  number: number;
  title: string;
  external_repo: string | null;
  is_pull_request: boolean;
  state: NodeState;
  issue_type: string | null;
  readiness_score: number | null;
  open_blockers: number;
  total_blockers: number;
  unblocks: number;
};

export type LogicTie = {
  blocker_id: number;
  blocked_id: number;
  sources: ("github" | "user" | "text")[];
  excerpt: string | null;
  /** The issue the excerpt is from: "#12", or "owner/repo#12" in another repository. */
  mentioned_in: string | null;
  loop: boolean;
  implied: boolean;
};

export type LogicPayload = {
  nodes: LogicNode[];
  ties: LogicTie[];
  parents: { parent_id: number; child_id: number }[];
  longest_chain: number[];
  github_synced_at: string | null;
};

export const tieKey = (from: number, to: number) => `${from}-${to}`;

/** "#12", or "owner/repo#12" for an issue in another repository. */
export const nodeRef = (node: LogicNode) => `${node.external_repo ?? ""}#${node.number}`;

/** One line under the title saying where the issue stands. */
export function nodeStatus(node: LogicNode): string {
  const unblocks = node.unblocks ? ` · unblocks ${node.unblocks}` : "";
  switch (node.state) {
    case "done":
      return "Done";
    case "loop":
      return "In a loop";
    case "blocked":
      return `Waiting on ${node.open_blockers}${unblocks}`;
    case "external":
      return `Open in ${node.external_repo}${unblocks}`;
    default:
      return `Ready${unblocks}`;
  }
}
