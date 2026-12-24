/**
 * Ordering and spacing for the layered graph: which item sits above which in each
 * column, and how far down. An item is an issue, or a lane where a long arrow
 * passes through a column between issues.
 */

export type Item = { key: string; size: number };
export type Link = { from: string; to: string };

type Neighbours = Map<string, string[]>;

const ORDER_SWEEPS = 24;
/** Ordering stops once this many sweeps in a row have gained nothing. */
const PATIENCE = 4;
const SPACING_SWEEPS = 16;

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

function indexOf(column: Item[]): Map<string, number> {
  return new Map(column.map((item, index) => [item.key, index]));
}

/** Crossings between the arrows of two items when `a` is drawn directly above `b`. */
function pairCrossings(a: number[], b: number[]): number {
  let count = 0;
  for (const x of a) for (const y of b) if (x > y) count += 1;
  return count;
}

/**
 * Crossings between two adjacent columns. Counted as inversions with a Fenwick
 * tree, because comparing every pair of arrows is too slow once lanes pile up.
 */
function columnCrossings(column: Item[], next: Item[], after: Neighbours): number {
  const row = indexOf(next);
  const tree = new Array<number>(next.length + 1).fill(0);
  let placed = 0;
  let count = 0;
  for (const item of column) {
    const ends = (after.get(item.key) ?? []).map((key) => row.get(key)!);
    // Count against the items above first: one item's own arrows never cross.
    for (const end of ends) {
      let notBelow = 0;
      for (let i = end + 1; i > 0; i -= i & -i) notBelow += tree[i];
      count += placed - notBelow;
    }
    for (const end of ends) {
      for (let i = end + 1; i < tree.length; i += i & -i) tree[i] += 1;
      placed += 1;
    }
  }
  return count;
}

function neighboursOf(links: Link[]): { before: Neighbours; after: Neighbours } {
  const before: Neighbours = new Map();
  const after: Neighbours = new Map();
  const add = (map: Neighbours, key: string, value: string) =>
    map.set(key, [...(map.get(key) ?? []), value]);
  for (const { from, to } of links) {
    add(after, from, to);
    add(before, to, from);
  }
  return { before, after };
}

/** Swap vertical neighbours while that removes crossings on either side. */
function untanglePairs(columns: Item[][], before: Neighbours, after: Neighbours) {
  for (let improved = true, pass = 0; improved && pass < 10; pass += 1) {
    improved = false;
    columns.forEach((column, c) => {
      const left = indexOf(columns[c - 1] ?? []);
      const right = indexOf(columns[c + 1] ?? []);
      // Where each item's neighbours sit; swaps within this column do not move them.
      const ends = column.map(({ key }) => [
        (before.get(key) ?? []).map((k) => left.get(k)!),
        (after.get(key) ?? []).map((k) => right.get(k)!),
      ]);
      for (let i = 0; i + 1 < column.length; i += 1) {
        const upper = ends[i];
        const lower = ends[i + 1];
        const gain =
          pairCrossings(upper[0], lower[0]) -
          pairCrossings(lower[0], upper[0]) +
          pairCrossings(upper[1], lower[1]) -
          pairCrossings(lower[1], upper[1]);
        if (gain > 0) {
          [column[i], column[i + 1]] = [column[i + 1], column[i]];
          [ends[i], ends[i + 1]] = [lower, upper];
          improved = true;
        }
      }
    });
  }
}

/** Reorder every column to reduce arrow crossings. Links join adjacent columns only. */
export function orderColumns(start: Item[][], links: Link[]): Item[][] {
  const { before, after } = neighboursOf(links);
  const crossings = (columns: Item[][]) =>
    columns.slice(1).reduce((sum, next, c) => sum + columnCrossings(columns[c], next, after), 0);

  const columns = start.map((column) => [...column]);
  let best = columns.map((column) => [...column]);
  let fewest = crossings(best);
  let gainedAt = 0;
  const worthIt = (sweep: number) =>
    sweep < ORDER_SWEEPS && fewest > 0 && sweep - gainedAt <= PATIENCE;
  for (let sweep = 0; worthIt(sweep); sweep += 1) {
    const forward = sweep % 2 === 0;
    const near = forward ? before : after;
    for (let step = 1; step < columns.length; step += 1) {
      const c = forward ? step : columns.length - 1 - step;
      const row = indexOf(columns[forward ? c - 1 : c + 1]);
      const own = indexOf(columns[c]);
      const target = new Map(
        columns[c].map((item) => {
          const rows = (near.get(item.key) ?? []).map((key) => row.get(key)!);
          return [item.key, rows.length ? mean(rows) : own.get(item.key)!];
        }),
      );
      columns[c].sort(
        (a, b) => target.get(a.key)! - target.get(b.key)! || own.get(a.key)! - own.get(b.key)!,
      );
    }
    const candidate = columns.map((column) => [...column]);
    untanglePairs(candidate, before, after);
    const count = crossings(candidate);
    if (count < fewest) {
      fewest = count;
      gainedAt = sweep;
      best = candidate;
    }
  }
  return best;
}

/**
 * Centres as close as possible to `wanted` while keeping order and `gap` between
 * items: items that would overlap move together to their average wish.
 */
function settle(column: Item[], wanted: number[], gap: number): number[] {
  let offset = 0;
  const offsets = column.map((item, i) => {
    if (i > 0) offset += (column[i - 1].size + item.size) / 2 + gap;
    return offset;
  });
  const blocks: { sum: number; count: number }[] = [];
  wanted.forEach((want, i) => {
    let block = { sum: want - offsets[i], count: 1 };
    while (blocks.length) {
      const above = blocks[blocks.length - 1];
      if (above.sum / above.count < block.sum / block.count) break;
      blocks.pop();
      block = { sum: above.sum + block.sum, count: above.count + block.count };
    }
    blocks.push(block);
  });
  const shifts = blocks.flatMap((block) =>
    Array.from({ length: block.count }, () => block.sum / block.count),
  );
  return offsets.map((o, i) => o + shifts[i]);
}

/** Vertical centre of every item, lining items up with what they connect to. */
export function spaceColumns(columns: Item[][], links: Link[], gap: number): Map<string, number> {
  const { before, after } = neighboursOf(links);
  const centre = new Map<string, number>();
  for (const column of columns) {
    settle(column, column.map(() => 0), gap).forEach((y, i) => centre.set(column[i].key, y));
  }
  for (let sweep = 0; sweep < SPACING_SWEEPS; sweep += 1) {
    const forward = sweep % 2 === 0;
    for (let step = 0; step < columns.length; step += 1) {
      const column = columns[forward ? step : columns.length - 1 - step];
      const wanted = column.map(({ key }) => {
        const near = [...(before.get(key) ?? []), ...(after.get(key) ?? [])];
        return near.length ? mean(near.map((k) => centre.get(k)!)) : centre.get(key)!;
      });
      settle(column, wanted, gap).forEach((y, i) => centre.set(column[i].key, y));
    }
  }
  return centre;
}
