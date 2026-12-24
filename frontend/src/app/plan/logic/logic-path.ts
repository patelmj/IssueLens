import { GAP_X, NODE_HEIGHT, NODE_WIDTH, type Point, type Route } from "./logic-layout";

type Stretch = { start: string; command: string; middle: Point };

/** The curves and lanes of a routed arrow, in the order of `route.shared`. */
function stretches(from: Point, to: Point, lanes: number[]): Stretch[] {
  const bend = GAP_X / 2;
  const found: Stretch[] = [];
  let x = from.x + NODE_WIDTH;
  let y = from.y + NODE_HEIGHT / 2;
  const add = (command: string, x2: number, y2: number) => {
    found.push({ start: `M${x},${y}`, command, middle: { x: (x + x2) / 2, y: (y + y2) / 2 } });
    x = x2;
    y = y2;
  };
  const curve = (x2: number, y2: number) =>
    add(`C${x + bend},${y} ${x2 - bend},${y2} ${x2},${y2}`, x2, y2);
  for (const lane of lanes) {
    curve(x + GAP_X, lane);
    add(`L${x + NODE_WIDTH},${lane}`, x + NODE_WIDTH, lane);
  }
  curve(to.x, to.y + NODE_HEIGHT / 2);
  return found;
}

export function arrowPath(from: Point, to: Point, route?: Route): string {
  if (route?.lanes.length) {
    const parts = stretches(from, to, route.lanes);
    return [parts[0].start, ...parts.map((part) => part.command)].join(" ");
  }
  const x1 = from.x + NODE_WIDTH;
  const y1 = from.y + NODE_HEIGHT / 2;
  const y2 = to.y + NODE_HEIGHT / 2;
  // A backward arrow, or a level one that skips a column without a lane, would
  // run behind the issues in between, so it dips below them instead.
  const detour = to.x < x1 || (to.x - x1 > GAP_X && y1 === y2);
  const bend = detour ? GAP_X : Math.max(28, (to.x - x1) / 2);
  const dip = detour ? NODE_HEIGHT : 0;
  return `M${x1},${y1} C${x1 + bend},${y1 + dip} ${to.x - bend},${y2 + dip} ${to.x},${y2}`;
}

/** The part of an arrow that no other arrow shares, so a click on it is unambiguous. */
export function hitPath(from: Point, to: Point, route?: Route): string {
  if (!route?.lanes.length) return arrowPath(from, to);
  return stretches(from, to, route.lanes)
    .flatMap((part, i) => {
      if (route.shared[i]) return [];
      // Start a new subpath unless this carries on from the stretch before.
      return i > 0 && !route.shared[i - 1] ? [part.command] : [part.start, part.command];
    })
    .join(" ");
}

/** Where the popover of an arrow hangs: a point on its unshared part. */
export function anchorPoint(from: Point, to: Point, route?: Route): Point {
  if (route?.lanes.length) {
    const own = stretches(from, to, route.lanes).filter((_, i) => !route.shared[i]);
    if (own.length) return own[Math.floor(own.length / 2)].middle;
  }
  return {
    x: (from.x + NODE_WIDTH + to.x) / 2,
    y: (from.y + to.y + NODE_HEIGHT) / 2,
  };
}
