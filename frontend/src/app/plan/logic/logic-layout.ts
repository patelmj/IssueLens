import { orderColumns, spaceColumns, type Item, type Link } from "./logic-order";

export const NODE_WIDTH = 184;
export const NODE_HEIGHT = 58;
export const GAP_X = 80;
const GAP_Y = 12;
/** Height of a lane: where a long arrow passes through a column between issues. */
const LANE = 4;
const GROUP_GAP = 26;
const PAD = 20;
export const HEADER_HEIGHT = 28;

export type Arrow = { from: number; to: number };
export type Point = { x: number; y: number };

/** How a forward arrow gets from its source to its target. */
export type Route = {
  /** Height of the lane in each column the arrow passes, left to right. */
  lanes: number[];
  /**
   * One flag per stretch, alternating curve and lane (curve, lane, curve, …,
   * curve): whether another arrow is drawn along the same stretch.
   */
  shared: boolean[];
};

export type LogicLayout = {
  positions: Map<number, Point>;
  /** Keyed "from-to"; arrows that point backward or stay in a column have none. */
  routes: Map<string, Route>;
  width: number;
  height: number;
  columns: number;
};

export const columnX = (column: number) => PAD + column * (NODE_WIDTH + GAP_X);

const byEnds = (a: Arrow, b: Arrow) => a.from - b.from || a.to - b.to;

function connectedGroups(ids: number[], arrows: Arrow[]): number[][] {
  const neighbours = new Map<number, number[]>(ids.map((id) => [id, []]));
  for (const { from, to } of arrows) {
    neighbours.get(from)?.push(to);
    neighbours.get(to)?.push(from);
  }
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const group = [id];
    for (let i = 0; i < group.length; i += 1) {
      for (const next of neighbours.get(group[i]) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        group.push(next);
      }
    }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length);
}

/** Whether `id` is `other`, or has it somewhere among its blockers. */
function comesAfter(id: number, other: number, blockers: Map<number, number[]>): boolean {
  const seen = new Set([id]);
  for (const current of seen) {
    for (const blocker of blockers.get(current) ?? []) seen.add(blocker);
  }
  return seen.has(other);
}

/**
 * The column of each issue: one after its last blocker. Ties decide; a sub-issue
 * arrow only counts when it would not close a cycle.
 */
function columnsOf(ids: number[], ties: Arrow[], subArrows: Arrow[]): Map<number, number> {
  const blockers = new Map<number, number[]>(ids.map((id) => [id, []]));
  for (const { from, to } of ties) blockers.get(to)?.push(from);
  for (const { from, to } of subArrows) {
    if (!comesAfter(from, to, blockers)) blockers.get(to)?.push(from);
  }

  const depths = new Map<number, number>();
  const visiting = new Set<number>();
  const depthOf = (id: number): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    visiting.add(id);
    let depth = 0;
    for (const blocker of blockers.get(id) ?? []) {
      // A blocker still being visited closes a loop; ignore that arrow for depth.
      if (!visiting.has(blocker)) depth = Math.max(depth, depthOf(blocker) + 1);
    }
    visiting.delete(id);
    depths.set(id, depth);
    return depth;
  };
  ids.forEach(depthOf);
  return depths;
}

/**
 * The items of every column a group occupies and the links between neighbouring
 * columns. An arrow that skips columns gets a lane in each one. Lanes are shared
 * per hub: its source, or its target when more long arrows meet there. Only the
 * arrows in `clickable` count towards what is shared, as no other can be clicked.
 */
function laneGraph(
  group: number[],
  arrows: Arrow[],
  depths: Map<number, number>,
  clickable: Set<string>,
) {
  const columns: Item[][] = Array.from(
    { length: Math.max(...group.map((id) => depths.get(id)!)) + 1 },
    () => [],
  );
  for (const id of group) columns[depths.get(id)!].push({ key: `${id}`, size: NODE_HEIGHT });

  const span = ({ from, to }: Arrow) => depths.get(to)! - depths.get(from)!;
  const outgoing = new Map<number, number>();
  const incoming = new Map<number, number>();
  for (const arrow of arrows.filter((a) => span(a) > 1)) {
    outgoing.set(arrow.from, (outgoing.get(arrow.from) ?? 0) + 1);
    incoming.set(arrow.to, (incoming.get(arrow.to) ?? 0) + 1);
  }

  const links = new Map<string, Link>();
  const lanes = new Set<string>();
  const paths = new Map<string, string[]>();
  const uses = new Map<string, number>();
  const count = (stretch: string) => uses.set(stretch, (uses.get(stretch) ?? 0) + 1);
  for (const arrow of arrows.filter((a) => span(a) > 0)) {
    const { from, to } = arrow;
    const counted = clickable.has(`${from}-${to}`);
    const hub = (outgoing.get(from) ?? 0) >= (incoming.get(to) ?? 0) ? `s${from}` : `t${to}`;
    const path = [`${from}`];
    for (let column = depths.get(from)! + 1; column < depths.get(to)!; column += 1) {
      const key = `${hub}@${column}`;
      if (!lanes.has(key)) {
        lanes.add(key);
        columns[column].push({ key, size: LANE });
      }
      path.push(key);
      if (counted) count(key);
    }
    path.push(`${to}`);
    for (let i = 1; i < path.length; i += 1) {
      const link = `${path[i - 1]}>${path[i]}`;
      links.set(link, { from: path[i - 1], to: path[i] });
      if (counted) count(link);
    }
    paths.set(`${from}-${to}`, path);
  }
  return { columns, links: [...links.values()], paths, uses };
}

/**
 * Left-to-right layout: an issue sits one column after its last blocker, arrows
 * that skip columns run in lanes between issues, and unrelated groups stack
 * vertically. The result does not depend on the order of the arguments.
 */
export function layoutLogic(ids: number[], ties: Arrow[], subArrows: Arrow[] = []): LogicLayout {
  const sorted = [...ids].sort((a, b) => a - b);
  const known = new Set(sorted);
  const shown = (arrows: Arrow[]) =>
    arrows.filter((a) => known.has(a.from) && known.has(a.to)).sort(byEnds);
  const tieArrows = shown(ties);
  const parentArrows = shown(subArrows);
  const depths = columnsOf(sorted, tieArrows, parentArrows);
  // A sub-issue arrow may repeat a tie; both are then one line.
  const arrows = [
    ...new Map(
      [...tieArrows, ...parentArrows].map((a) => [`${a.from}-${a.to}`, a]),
    ).values(),
  ].sort(byEnds);

  const tied = new Set(tieArrows.map((a) => `${a.from}-${a.to}`));
  const positions = new Map<number, Point>();
  const routes = new Map<string, Route>();
  let top = HEADER_HEIGHT + GROUP_GAP / 2;
  let columns = 0;
  for (const group of connectedGroups(sorted, arrows)) {
    const members = new Set(group);
    const graph = laneGraph(
      group,
      arrows.filter((a) => members.has(a.from)),
      depths,
      tied,
    );
    const ordered = orderColumns(graph.columns, graph.links);
    const centres = spaceColumns(ordered, graph.links, GAP_Y);
    let highest = Infinity;
    let lowest = -Infinity;
    for (const item of ordered.flat()) {
      highest = Math.min(highest, centres.get(item.key)! - item.size / 2);
      lowest = Math.max(lowest, centres.get(item.key)! + item.size / 2);
    }
    const heightOf = (key: string) => centres.get(key)! - highest + top;
    for (const id of group) {
      positions.set(id, {
        x: columnX(depths.get(id)!),
        y: heightOf(`${id}`) - NODE_HEIGHT / 2,
      });
    }
    for (const [arrow, path] of graph.paths) {
      const shared = path.slice(1).flatMap((key, i) => {
        const curve = (graph.uses.get(`${path[i]}>${key}`) ?? 0) > 1;
        // The last key is the target itself, which is not a stretch.
        return i < path.length - 2 ? [curve, (graph.uses.get(key) ?? 0) > 1] : [curve];
      });
      routes.set(arrow, { lanes: path.slice(1, -1).map(heightOf), shared });
    }
    columns = Math.max(columns, graph.columns.length);
    top += lowest - highest + GROUP_GAP;
  }
  return { positions, routes, columns, width: columnX(columns) - GAP_X + PAD, height: top };
}

/** Every issue upstream or downstream of `start`, including itself. */
export function chainOf(start: number, arrows: Arrow[]): Set<number> {
  const chain = new Set([start]);
  const walk = (near: "from" | "to", far: "from" | "to") => {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const id = queue.pop()!;
      for (const arrow of arrows) {
        if (arrow[near] !== id || seen.has(arrow[far])) continue;
        seen.add(arrow[far]);
        chain.add(arrow[far]);
        queue.push(arrow[far]);
      }
    }
  };
  walk("from", "to");
  walk("to", "from");
  return chain;
}
