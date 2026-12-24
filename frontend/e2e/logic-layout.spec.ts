import { expect, test } from "@playwright/test";
import {
  layoutLogic,
  NODE_HEIGHT,
  NODE_WIDTH,
  type Arrow,
  type LogicLayout,
} from "../src/app/plan/logic/logic-layout";
import { orderColumns, type Link } from "../src/app/plan/logic/logic-order";
import { arrowPath, hitPath } from "../src/app/plan/logic/logic-path";

/** Deterministic pseudo-random numbers in [0, 1) (mulberry32). */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random graph without loops: every arrow goes from a lower id to a higher one. */
function randomGraph(seed: number, nodes: number, arrows: number, reach: number) {
  const random = seeded(seed);
  const ids = Array.from({ length: nodes }, (_, i) => i + 1);
  const found = new Map<string, Arrow>();
  while (found.size < arrows) {
    const from = 1 + Math.floor(random() * (nodes - 1));
    const to = Math.min(nodes, from + 1 + Math.floor(random() * reach));
    found.set(`${from}-${to}`, { from, to });
  }
  return { ids, arrows: [...found.values()] };
}

type Point = [number, number];

/** Points along a path made of M, L and C commands. */
function sample(path: string, steps = 24): Point[][] {
  const tokens = path.match(/[MCL]|-?[\d.]+(?:e-?\d+)?/g)!;
  const runs: Point[][] = [];
  let at: Point = [0, 0];
  let i = 0;
  const next = (): Point => [Number(tokens[i++]), Number(tokens[i++])];
  while (i < tokens.length) {
    const command = tokens[i++];
    if (command === "M") {
      at = next();
      runs.push([at]);
      continue;
    }
    const [a, b, end] =
      command === "C" ? [next(), next(), next()] : [null, null, next()];
    for (let step = 1; step <= steps; step += 1) {
      const u = step / steps;
      const v = 1 - u;
      runs.at(-1)!.push(
        [0, 1].map((axis) =>
          a && b
            ? v ** 3 * at[axis] +
              3 * v * v * u * a[axis] +
              3 * v * u * u * b[axis] +
              u ** 3 * end[axis]
            : v * at[axis] + u * end[axis],
        ) as Point,
      );
    }
    at = end;
  }
  return runs;
}

const route = (layout: LogicLayout, { from, to }: Arrow) => layout.routes.get(`${from}-${to}`);

const drawn = (layout: LogicLayout, arrow: Arrow) =>
  arrowPath(layout.positions.get(arrow.from)!, layout.positions.get(arrow.to)!, route(layout, arrow));

const clickable = (layout: LogicLayout, arrow: Arrow) =>
  hitPath(layout.positions.get(arrow.from)!, layout.positions.get(arrow.to)!, route(layout, arrow));

/** Arrows that run behind an issue which is not one of their ends. */
function hidden(layout: LogicLayout, arrows: Arrow[]): string[] {
  return arrows.flatMap((arrow) => {
    const points = sample(drawn(layout, arrow)).flat();
    return [...layout.positions]
      .filter(([id]) => id !== arrow.from && id !== arrow.to)
      .filter(([, at]) =>
        points.some(
          ([x, y]) =>
            x > at.x + 1 &&
            x < at.x + NODE_WIDTH - 1 &&
            y > at.y + 1 &&
            y < at.y + NODE_HEIGHT - 1,
        ),
      )
      .map(([id]) => `${arrow.from}-${arrow.to} behind ${id}`);
  });
}

function overlaps(layout: LogicLayout): string[] {
  const all = [...layout.positions];
  return all.flatMap(([a, p], i) =>
    all
      .slice(i + 1)
      .filter(([, q]) => Math.abs(p.x - q.x) < NODE_WIDTH && Math.abs(p.y - q.y) < NODE_HEIGHT)
      .map(([b]) => `${a} over ${b}`),
  );
}

function crossings(layout: LogicLayout, arrows: Arrow[]): number {
  const lines = arrows.map((arrow) => sample(drawn(layout, arrow), 12).flat());
  const side = (a: Point, b: Point, c: Point) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const apart = (a: number, b: number) => (a > 1e-6 && b < -1e-6) || (a < -1e-6 && b > 1e-6);
  let count = 0;
  lines.forEach((one, i) => {
    for (const two of lines.slice(i + 1)) {
      for (let a = 1; a < one.length; a += 1) {
        for (let b = 1; b < two.length; b += 1) {
          const [p, q, r, s] = [one[a - 1], one[a], two[b - 1], two[b]];
          if (apart(side(p, q, r), side(p, q, s)) && apart(side(r, s, p), side(r, s, q))) {
            count += 1;
          }
        }
      }
    }
  });
  return count;
}

test("no arrow runs behind an issue and issues never overlap", () => {
  const { ids, arrows } = randomGraph(7, 70, 120, 30);
  const layout = layoutLogic(ids, arrows);
  expect(layout.positions.size).toBe(70);
  expect(arrows.some((arrow) => (route(layout, arrow)?.lanes.length ?? 0) > 1)).toBe(true);
  expect(hidden(layout, arrows)).toEqual([]);
  expect(overlaps(layout)).toEqual([]);
  for (const [, at] of layout.positions) {
    expect(at.y).toBeGreaterThan(0);
    expect(at.y + NODE_HEIGHT).toBeLessThanOrEqual(layout.height);
  }
});

test("a graph that can be drawn without crossings has none", () => {
  // Two parallel chains whose ids are interleaved against each other, plus a
  // long arrow that can run along the outside.
  const arrows = [
    { from: 1, to: 6 },
    { from: 2, to: 5 },
    { from: 6, to: 7 },
    { from: 5, to: 8 },
    { from: 7, to: 10 },
    { from: 8, to: 9 },
    { from: 1, to: 10 },
  ];
  const layout = layoutLogic([1, 2, 5, 6, 7, 8, 9, 10], arrows);
  expect(crossings(layout, arrows)).toBe(0);
  expect(hidden(layout, arrows)).toEqual([]);
});

test("a long arrow has one lane for every column it passes", () => {
  const arrows = [
    { from: 1, to: 2 },
    { from: 2, to: 3 },
    { from: 3, to: 4 },
    { from: 4, to: 5 },
    { from: 1, to: 5 },
  ];
  const layout = layoutLogic([1, 2, 3, 4, 5], arrows);
  expect(route(layout, { from: 1, to: 5 })!.lanes).toHaveLength(3);
  expect(route(layout, { from: 1, to: 2 })!.lanes).toHaveLength(0);
});

test("a sub-issue arrow is routed like a tie", () => {
  const ties = [
    { from: 1, to: 2 },
    { from: 2, to: 3 },
  ];
  const layout = layoutLogic([1, 2, 3], ties, [{ from: 1, to: 3 }]);
  expect(route(layout, { from: 1, to: 3 })!.lanes).toHaveLength(1);
  expect(hidden(layout, [{ from: 1, to: 3 }])).toEqual([]);
});

test("the order of the input does not change the picture", () => {
  const { ids, arrows } = randomGraph(11, 50, 90, 20);
  const subs = [
    { from: 3, to: 40 },
    { from: 40, to: 3 },
    { from: 8, to: 9 },
  ];
  const random = seeded(3);
  const shuffle = <T>(items: T[]) =>
    items
      .map((item) => [random(), item] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, item]) => item);
  const snapshot = (layout: LogicLayout) => ({
    positions: [...layout.positions].sort((a, b) => a[0] - b[0]),
    routes: [...layout.routes].sort((a, b) => a[0].localeCompare(b[0])),
    size: [layout.width, layout.height, layout.columns],
  });
  expect(snapshot(layoutLogic(shuffle(ids), shuffle(arrows), shuffle(subs)))).toEqual(
    snapshot(layoutLogic(ids, arrows, subs)),
  );
});

test("loops terminate and every issue is placed", () => {
  const ids = Array.from({ length: 40 }, (_, i) => i + 1);
  const ring = ids.map((id) => ({ from: id, to: (id % 40) + 1 }));
  const chords = ids.slice(0, 20).map((id) => ({ from: id + 15, to: id }));
  const layout = layoutLogic(ids, [...ring, ...chords]);
  expect(layout.positions.size).toBe(40);
  expect(overlaps(layout)).toEqual([]);
});

test("300 issues and 600 ties lay out in under a second", () => {
  const { ids, arrows } = randomGraph(5, 300, 600, 80);
  const started = performance.now();
  const layout = layoutLogic(ids, arrows);
  const took = performance.now() - started;
  expect(layout.positions.size).toBe(300);
  expect(took).toBeLessThan(1000);
});

/** Each drawn stretch of a path, as "start command". */
function stretches(path: string): string[] {
  let at = "";
  return (path.match(/[MCL][^MCL]*/g) ?? []).flatMap((part) => {
    const command = part.trim();
    const from = at;
    at = command.slice(1).trim().split(" ").at(-1)!;
    return command.startsWith("M") ? [] : [`${from} ${command}`];
  });
}

for (const [hub, arrows, ids] of [
  [
    "source",
    [
      { from: 1, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 4 },
      { from: 1, to: 4 },
      { from: 1, to: 5 },
      { from: 3, to: 5 },
    ],
    [1, 2, 3, 4, 5],
  ],
  [
    "target",
    [
      { from: 1, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 4 },
      { from: 1, to: 4 },
      { from: 5, to: 4 },
    ],
    [1, 2, 3, 4, 5],
  ],
] as const) {
  test(`arrows sharing a ${hub} trunk are only clickable where they differ`, () => {
    const layout = layoutLogic([...ids], [...arrows]);
    const long = arrows.filter((arrow) => route(layout, arrow)!.lanes.length > 0);
    expect(long).toHaveLength(2);
    const [one, two] = long.map((arrow) => stretches(drawn(layout, arrow)));
    expect(one.filter((stretch) => two.includes(stretch)).length).toBeGreaterThan(0);
    const [hitOne, hitTwo] = long.map((arrow) => stretches(clickable(layout, arrow)));
    expect(hitOne.length).toBeGreaterThan(0);
    expect(hitTwo.length).toBeGreaterThan(0);
    expect(hitOne.filter((stretch) => hitTwo.includes(stretch))).toEqual([]);
    for (const arrow of arrows) expect(clickable(layout, arrow)).toContain("C");
  });
}

/** Crossings between the links of neighbouring columns, by row number. */
function rowCrossings(columns: { key: string }[][], links: Link[]): number {
  const places = new Map(
    columns.flatMap((column, c) => column.map(({ key }, row) => [key, { c, row }] as const)),
  );
  let count = 0;
  links.forEach((one, i) => {
    for (const two of links.slice(i + 1)) {
      const [a, b, p, q] = [one.from, one.to, two.from, two.to].map((key) => places.get(key)!);
      if (a.c === p.c && (a.row - p.row) * (b.row - q.row) < 0) count += 1;
    }
  });
  return count;
}

const columnsOfKeys = (...columns: string[][]) =>
  columns.map((column) => column.map((key) => ({ key, size: 1 })));

const linksOf = (...pairs: string[]) =>
  pairs.map((pair) => {
    const [from, to] = pair.split("-");
    return { from, to };
  });

test("ordering swaps two crossed arrows apart", () => {
  const start = columnsOfKeys(["a", "b"], ["c", "d"]);
  const links = linksOf("a-d", "b-c");
  expect(rowCrossings(start, links)).toBe(1);
  expect(rowCrossings(orderColumns(start, links), links)).toBe(0);
});

test("ordering swaps neighbours where averaging rows is not enough", () => {
  const start = columnsOfKeys(["a1", "a2", "a3"], ["b1", "b2", "b3"], ["c1", "c2"]);
  const links = linksOf("a1-b1", "a1-b2", "a2-b3", "a3-b2", "b1-c1", "b3-c1");
  expect(rowCrossings(start, links)).toBe(1);
  expect(rowCrossings(orderColumns(start, links), links)).toBe(0);
});

// 381 crossings with ordering, 1177 without it.
test("ordering keeps the crossings of a large graph low", () => {
  const { ids, arrows } = randomGraph(7, 70, 120, 30);
  expect(crossings(layoutLogic(ids, arrows), arrows)).toBeLessThanOrEqual(450);
});

test("many very long arrows still lay out in under a second", () => {
  const ids = Array.from({ length: 300 }, (_, i) => i + 1);
  const chain = ids.slice(1).map((id) => ({ from: id - 1, to: id }));
  const long = ids.slice(0, 150).map((id) => ({ from: id, to: id + 150 }));
  const started = performance.now();
  const layout = layoutLogic(ids, [...chain, ...long]);
  const took = performance.now() - started;
  expect(route(layout, long[0])!.lanes).toHaveLength(149);
  expect(took).toBeLessThan(1000);
});

test("a sub-issue line does not take away any of a tie's clickable stretch", () => {
  const ties = [
    { from: 1, to: 2 },
    { from: 2, to: 3 },
    { from: 3, to: 4 },
    { from: 1, to: 4 },
    { from: 3, to: 5 },
  ];
  const layout = layoutLogic([1, 2, 3, 4, 5], ties, [{ from: 1, to: 5 }]);
  const long = { from: 1, to: 4 };
  expect(route(layout, { from: 1, to: 5 })!.lanes.length).toBeGreaterThan(0);
  expect(stretches(clickable(layout, long))).toEqual(stretches(drawn(layout, long)));
});
