import { expect, test, type Page } from "@playwright/test";
import {
  chainOf,
  columnX,
  layoutLogic,
  NODE_HEIGHT,
} from "../src/app/plan/logic/logic-layout";
import { arrowPath } from "../src/app/plan/logic/logic-path";

const node = (id: number, state: string, over: Record<string, unknown> = {}) => ({
  issue_id: id,
  number: id + 10,
  title: `Issue ${id + 10}`,
  external_repo: null,
  is_pull_request: false,
  state,
  issue_type: "feature",
  readiness_score: 85,
  open_blockers: state === "blocked" ? 1 : 0,
  total_blockers: state === "blocked" ? 1 : 0,
  unblocks: 0,
  ...over,
});

const tie = (from: number, to: number, over: Record<string, unknown> = {}) => ({
  blocker_id: from,
  blocked_id: to,
  sources: ["github"],
  excerpt: null,
  loop: false,
  implied: false,
  ...over,
});

const payload = {
  nodes: [
    node(1, "ready", { unblocks: 2 }),
    node(2, "blocked", { issue_type: "bug", unblocks: 1 }),
    node(3, "blocked", { open_blockers: 2, total_blockers: 3 }),
    node(4, "done"),
    node(5, "standalone", { issue_type: "bug" }),
    node(6, "standalone"),
    node(7, "loop"),
    node(8, "loop"),
  ],
  ties: [
    tie(1, 2),
    tie(2, 3, { sources: ["text"], excerpt: "Depends on: #12" }),
    tie(1, 3, { implied: true }),
    tie(4, 3),
    tie(7, 8, { loop: true }),
    tie(8, 7, { loop: true }),
  ],
  parents: [{ parent_id: 6, child_id: 5 }],
  longest_chain: [1, 2, 3],
  github_synced_at: "2026-12-23T00:00:00Z",
};

type Call = { method: string; path: string; body: unknown };

type Options = {
  search?: string;
  /** A function is re-read on every request, so a test can change the graph. */
  data?: unknown;
  status?: number;
  /** Extra stubs, registered last so they win, before the page loads. */
  setup?: () => Promise<unknown>;
};

async function openLogic(
  page: Page,
  { search = "", data = payload, status = 204, setup }: Options = {},
) {
  const calls: Call[] = [];
  await page.route(/\/api\/backend\/repositories$/, (route) =>
    route.fulfill({ json: [{ id: 500, full_name: "octo/app" }] }),
  );
  await page.route(/\/api\/backend\/views$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/backend\/repositories\/500\/dependencies$/, (route) =>
    route.fulfill({ json: typeof data === "function" ? data() : data }),
  );
  await page.route(/\/api\/backend\/dependencies(\/.*)?$/, (route) => {
    const request = route.request();
    calls.push({
      method: request.method(),
      path: new URL(request.url()).pathname.replace("/api/backend", ""),
      body: request.postDataJSON(),
    });
    return status === 204
      ? route.fulfill({ status })
      : route.fulfill({ status, json: { detail: "this would make a loop" } });
  });
  await setup?.();
  await page.goto(`/plan/logic?repo_id=500${search}`);
  return calls;
}

test("layout puts issues after their blockers and survives loops", () => {
  const { positions, columns } = layoutLogic(
    [1, 2, 3, 7, 8],
    [
      { from: 1, to: 2 },
      { from: 2, to: 3 },
      { from: 1, to: 3 },
      { from: 7, to: 8 },
      { from: 8, to: 7 },
    ],
  );
  expect(columns).toBe(3);
  expect(positions.get(1)!.x).toBeLessThan(positions.get(2)!.x);
  expect(positions.get(2)!.x).toBeLessThan(positions.get(3)!.x);
  expect(new Set([...positions.values()].map((p) => `${p.x},${p.y}`)).size).toBe(5);
});

test("chainOf follows both directions but not siblings", () => {
  const arrows = [
    { from: 1, to: 2 },
    { from: 2, to: 3 },
    { from: 1, to: 9 },
  ];
  expect([...chainOf(2, arrows)].sort()).toEqual([1, 2, 3]);
});

test("arrows that would hide behind issues dip below them", () => {
  const at = (column: number) => ({ x: columnX(column), y: 0 });
  // Height of the curve's midpoint: (y0 + 3*c1 + 3*c2 + y3) / 8.
  const middle = (path: string) => {
    const [, y0, , c1, , c2, , y3] = path.match(/-?[\d.]+/g)!.map(Number);
    return (y0 + 3 * c1 + 3 * c2 + y3) / 8;
  };
  expect(middle(arrowPath(at(0), at(1)))).toBe(NODE_HEIGHT / 2);
  expect(middle(arrowPath(at(0), at(2)))).toBeGreaterThan(NODE_HEIGHT);
  expect(middle(arrowPath(at(1), at(0)))).toBeGreaterThan(NODE_HEIGHT);
});

test("the tie popover is not clipped by a one-row graph", async ({ page }) => {
  await openLogic(page, {
    data: {
      ...payload,
      nodes: [payload.nodes[0], payload.nodes[1]],
      ties: [tie(1, 2, { sources: ["text"], excerpt: "Depends on: #11" })],
      parents: [],
      longest_chain: [1, 2],
    },
  });
  await page.getByTestId("tie-1-2").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-popover")).toBeVisible();
  await expect(page.getByTestId("tie-remove")).toBeInViewport({ ratio: 1 });
});

test("shows ready, waiting, loops, the longest chain and standalone issues", async ({ page }) => {
  await openLogic(page);
  await expect(page.getByTestId("node-11")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("node-13")).toContainText("Waiting on 2");
  await expect(page.getByTestId("node-17")).toContainText("In a loop");
  await expect(page.getByTestId("tie-1-2")).toHaveAttribute("data-tone", "chain");
  await expect(page.getByTestId("tie-7-8")).toHaveAttribute("data-tone", "loop");
  await expect(page.getByTestId("logic-longest")).toHaveText("Longest chain: 3 issues");
  await expect(page.getByTestId("logic-summary")).toHaveText(
    "1 ready · 2 waiting · 2 standalone · 2 in a loop",
  );
  await expect(page.getByTestId("standalone-15")).toBeVisible();
  await expect(page.getByTestId("node-15")).toHaveCount(0);
});

test("finished, implied and sub-issue lines are opt-in", async ({ page }) => {
  await openLogic(page);
  await expect(page.getByTestId("node-11")).toBeVisible();
  await expect(page.getByTestId("node-14")).toHaveCount(0);
  await expect(page.getByTestId("tie-1-3")).toHaveCount(0);
  await page.getByTestId("toggle-done").click();
  await expect(page.getByTestId("node-14")).toBeVisible();
  await page.getByTestId("toggle-implied").click();
  await expect(page.getByTestId("tie-1-3")).toHaveCount(1);
  await page.getByTestId("toggle-subissues").click();
  await expect(page.getByTestId("subissue-5")).toHaveCount(1);
  await expect(page.getByTestId("node-15")).toBeVisible();
});

test("type filter dims the graph and narrows the standalone list", async ({ page }) => {
  await openLogic(page, { search: "&types=bug" });
  await expect(page.getByTestId("node-11")).toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("node-12")).not.toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("standalone-15")).toBeVisible();
  await expect(page.getByTestId("standalone-16")).toHaveCount(0);
});

test("selecting an issue fades everything outside its chain", async ({ page }) => {
  await openLogic(page);
  await page.getByTestId("node-12").click();
  await expect(page.getByTestId("node-17")).toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("node-13")).not.toHaveAttribute("data-dim", "true");
  await expect(page.getByTestId("issue-detail-panel")).toBeVisible();
});

test("faded arrows fade together, so a shared trunk does not add up", async ({ page }) => {
  await openLogic(page);
  await page.getByTestId("node-12").click();
  const faded = page.getByTestId("lines-faded");
  await expect(faded).toHaveAttribute("opacity", "0.12");
  await expect(faded.locator('[data-line="7-8"]')).toHaveCount(1);
  await expect(faded.locator('[data-line="1-2"]')).toHaveCount(0);
  await expect(page.getByTestId("lines-shown").locator('[data-line="1-2"]')).toHaveCount(1);
});

test("dragging from a dot adds a local tie", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("node-11").hover();
  const from = (await page.getByTestId("port-11").boundingBox())!;
  const to = (await page.getByTestId("node-17").boundingBox())!;
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => calls)
    .toEqual([
      { method: "POST", path: "/dependencies", body: { blocker_id: 1, blocked_id: 7 } },
    ]);
});

test("a rejected tie shows the reason", async ({ page }) => {
  await openLogic(page, { status: 409 });
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("tie-remove").click();
  await expect(page.getByTestId("tie-error")).toHaveText("this would make a loop");
});

test("an inferred tie shows its evidence and needs a confirm before GitHub", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-popover")).toContainText("Depends on: #12");
  await page.getByTestId("tie-github").click();
  expect(calls).toEqual([]);
  await page.getByTestId("tie-github-confirm").click();
  await expect
    .poll(() => calls)
    .toEqual([{ method: "PUT", path: "/dependencies/2/3/github", body: null }]);
});

test("a GitHub link can only be removed on GitHub", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("tie-1-2").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-remove")).toHaveCount(0);
  await page.getByTestId("tie-github").click();
  await page.getByTestId("tie-github-confirm").click();
  await expect
    .poll(() => calls)
    .toEqual([{ method: "DELETE", path: "/dependencies/1/2/github", body: null }]);
});

test("a repository without ties explains how to add them", async ({ page }) => {
  await openLogic(page, {
    data: { ...payload, nodes: [node(5, "standalone")], ties: [], parents: [], longest_chain: [] },
  });
  await expect(page.getByTestId("logic-empty")).toContainText("Depends on #12");
  await expect(page.getByTestId("standalone-15")).toBeVisible();
});

/* ---- helpers for dragging, several repositories and slow requests ---- */

const noTies = (...ids: number[]) => ({
  ...payload,
  nodes: ids.map((id) => node(id, "standalone")),
  ties: [],
  parents: [],
  longest_chain: [],
});

const pair = {
  ...payload,
  nodes: [node(1, "ready"), node(2, "blocked")],
  ties: [tie(1, 2, { sources: ["text"], excerpt: "Depends on: #11" })],
  parents: [],
  longest_chain: [1, 2],
};

const added = (from: number, to: number): Call => ({
  method: "POST",
  path: "/dependencies",
  body: { blocker_id: from, blocked_id: to },
});

async function centre(page: Page, testId: string) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function grab(page: Page, portNumber: number) {
  const from = await centre(page, `port-${portNumber}`);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
}

async function moveTo(page: Page, testId: string) {
  const to = await centre(page, testId);
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

async function drag(page: Page, portNumber: number, targetTestId: string) {
  await grab(page, portNumber);
  await moveTo(page, targetTestId);
  await page.mouse.up();
}

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Repositories 500 and 600; `before600` delays the second one's graph. */
async function stubTwoRepos(page: Page, before600?: Promise<void>) {
  const gets600: number[] = [];
  await page.route(/\/api\/backend\/repositories$/, (route) =>
    route.fulfill({
      json: [
        { id: 500, full_name: "octo/app" },
        { id: 600, full_name: "octo/other" },
      ],
    }),
  );
  await page.route(/\/api\/backend\/views$/, (route) =>
    route.fulfill({
      json: [
        {
          id: 9,
          name: "Other bugs",
          view_kind: "logic",
          repository_id: 600,
          filters: { types: ["bug"], readiness: null },
          position: 0,
          created_at: "2026-12-23T00:00:00Z",
        },
      ],
    }),
  );
  await page.route(/\/api\/backend\/repositories\/600\/dependencies$/, async (route) => {
    gets600.push(Date.now());
    await before600;
    await route.fulfill({
      json: {
        ...payload,
        nodes: [node(21, "ready"), node(22, "blocked")],
        ties: [tie(21, 22)],
        parents: [],
        longest_chain: [21, 22],
      },
    });
  });
  return gets600;
}

/* ---- sub-issue lines ---- */

test("a sub-issue line never reverses a real tie", () => {
  // 1 blocks its own child 2: the sub-issue arrow runs 2 -> 1 and closes a loop.
  for (const ids of [
    [1, 2],
    [2, 1],
  ]) {
    const { positions } = layoutLogic(ids, [{ from: 1, to: 2 }], [{ from: 2, to: 1 }]);
    expect(positions.get(1)!.x).toBeLessThan(positions.get(2)!.x);
  }
  const free = layoutLogic([5, 6], [], [{ from: 5, to: 6 }]);
  expect(free.positions.get(5)!.x).toBeLessThan(free.positions.get(6)!.x);
});

test("a sub-issue line pulls in a standalone issue only when both ends show", async ({ page }) => {
  await openLogic(page, { data: { ...payload, parents: [{ parent_id: 4, child_id: 5 }] } });
  await page.getByTestId("toggle-subissues").click();
  await expect(page.getByTestId("standalone-15")).toBeVisible();
  await expect(page.getByTestId("node-15")).toHaveCount(0);
  await page.getByTestId("toggle-done").click();
  await expect(page.getByTestId("node-15")).toBeVisible();
  await expect(page.getByTestId("standalone-15")).toHaveCount(0);
});

/* ---- keyboard ---- */

test("arrows show focus, open with Space and get focus back on close", async ({ page }) => {
  await openLogic(page);
  const arrow = page.getByTestId("tie-2-3");
  const ring = page.getByTestId("tie-focus-2-3");
  await expect(ring).toHaveCSS("opacity", "0");
  // Room below the page, so that Space would have somewhere to scroll to.
  await expect(page.getByTestId("logic-canvas")).toBeVisible();
  await page.evaluate(() => (document.body.style.paddingBottom = "2000px"));
  expect(
    await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
  ).toBeGreaterThan(0);
  await arrow.focus();
  await expect(ring).toHaveCSS("opacity", "1");
  await page.evaluate(() =>
    window.addEventListener("keydown", (e) => {
      if (e.key === " ") document.body.dataset.spacePrevented = String(e.defaultPrevented);
    }),
  );
  const scrolled = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("Space");
  await expect(page.getByTestId("tie-popover")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-space-prevented", "true");
  await expect(page.getByTestId("tie-popover")).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tie-popover")).toHaveCount(0);
  await expect(arrow).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(arrow).toBeFocused();
});

test("the confirm step keeps keyboard focus inside the popover", async ({ page }) => {
  const calls = await openLogic(page);
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("tie-github").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-popover")).toBeFocused();
  expect(calls).toEqual([]);
});

test("removing a tie moves focus to the issue that was waiting", async ({ page }) => {
  let current: unknown = payload;
  await openLogic(page, { data: () => current });
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  current = { ...payload, ties: payload.ties.filter((t) => t.blocker_id !== 2) };
  await page.getByTestId("tie-remove").click();
  await expect(page.getByTestId("tie-popover")).toHaveCount(0);
  await expect(page.getByTestId("node-13")).toBeFocused();
});

/* ---- popover ---- */

test("the popover stays inside the canvas and follows the layout", async ({ page }) => {
  await openLogic(page, { data: pair });
  await page.getByTestId("tie-1-2").focus();
  await page.keyboard.press("Enter");
  const canvas = (await page.getByTestId("logic-canvas").boundingBox())!;
  const popover = (await page.getByTestId("tie-popover").boundingBox())!;
  expect(popover.x).toBeGreaterThanOrEqual(canvas.x);
  expect(popover.x + popover.width).toBeLessThanOrEqual(canvas.x + canvas.width + 0.5);
});

test("an open popover moves with its arrow", async ({ page }) => {
  await openLogic(page);
  await page.getByTestId("tie-7-8").focus();
  await page.keyboard.press("Enter");
  const gap = async () =>
    (await page.getByTestId("tie-popover").boundingBox())!.y -
    (await page.getByTestId("node-17").boundingBox())!.y;
  await expect(page.getByTestId("tie-popover")).toBeVisible();
  const before = await gap();
  const top = (await page.getByTestId("node-17").boundingBox())!.y;
  await page.getByTestId("toggle-subissues").click();
  await expect
    .poll(async () => (await page.getByTestId("node-17").boundingBox())!.y)
    .not.toBe(top);
  expect(await gap()).toBeCloseTo(before, 0);
});

test("selecting another arrow clears the error", async ({ page }) => {
  await openLogic(page, { status: 409 });
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("tie-remove").click();
  await expect(page.getByTestId("tie-error")).toBeVisible();
  await page.getByTestId("tie-1-2").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-error")).toHaveCount(0);
});

/* ---- dragging ---- */

test("a repository with no ties can get its first one", async ({ page }) => {
  const calls = await openLogic(page, { data: noTies(5, 6) });
  await drag(page, 15, "standalone-16");
  await expect.poll(() => calls).toEqual([added(5, 6)]);
});

test("a graph issue can be dragged onto a standalone one", async ({ page }) => {
  const calls = await openLogic(page);
  await drag(page, 11, "standalone-16");
  await expect.poll(() => calls).toEqual([added(1, 6)]);
});

test("dropping on itself or on empty space sends nothing", async ({ page }) => {
  const calls = await openLogic(page);
  await drag(page, 11, "node-11");
  await grab(page, 11);
  await page.mouse.move(5, 500, { steps: 4 });
  await page.mouse.up();
  await drag(page, 11, "node-17");
  await expect.poll(() => calls).toEqual([added(1, 7)]);
});

for (const [how, cancel] of [
  ["Escape", (page: Page) => page.keyboard.press("Escape")],
  [
    "pointercancel",
    (page: Page) =>
      page.evaluate(() =>
        window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })),
      ),
  ],
  [
    "a move with no button held",
    (page: Page) =>
      page.evaluate(() =>
        window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, buttons: 0 })),
      ),
  ],
] as const) {
  test(`${how} cancels a drag`, async ({ page }) => {
    const calls = await openLogic(page);
    await grab(page, 11);
    await moveTo(page, "node-17");
    await expect(page.getByTestId("tie-wire")).toBeVisible();
    await cancel(page);
    await expect(page.getByTestId("tie-wire")).toHaveCount(0);
    await page.mouse.up();
    await drag(page, 11, "node-18");
    await expect.poll(() => calls).toEqual([added(1, 8)]);
  });
}

test("after scrolling mid-drag, the drop goes to what is under the pointer", async ({ page }) => {
  const ids = Array.from({ length: 90 }, (_, i) => i + 1);
  const calls = await openLogic(page, { data: noTies(...ids) });
  await grab(page, 11);
  const box = (await page.getByTestId("standalone-41").boundingBox())!;
  // Where standalone-41 will be once the page has scrolled, inside the viewport.
  const at = { x: box.x + 20, y: box.y + box.height / 2 - 600 };
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.mouse.wheel(0, 600);
  await expect
    .poll(async () => (await page.getByTestId("standalone-41").boundingBox())!.y)
    .toBeCloseTo(box.y - 600, 0);
  await page.mouse.up();
  await expect.poll(() => calls).toEqual([added(1, 31)]);
});

test("new drags are ignored while a tie is being saved", async ({ page }) => {
  const save = gate();
  const posts: unknown[] = [];
  await openLogic(page, {
    setup: () =>
      page.route(/\/api\/backend\/dependencies$/, async (route) => {
        posts.push(route.request().postDataJSON());
        await save.opened;
        await route.fulfill({ status: 204 });
      }),
  });
  await drag(page, 11, "node-17");
  await expect.poll(() => posts.length).toBe(1);
  await grab(page, 11);
  await moveTo(page, "node-18");
  await expect(page.getByTestId("tie-wire")).toHaveCount(0);
  await page.mouse.up();
  save.open();
  await expect.poll(() => posts.length).toBe(1);
});

/* ---- repositories ---- */

test("the old graph is inert while the next repository loads", async ({ page }) => {
  const load = gate();
  await openLogic(page, { setup: () => stubTwoRepos(page, load.opened) });
  await expect(page.getByTestId("node-11")).toBeVisible();
  await page.getByLabel("Repository").selectOption("600");
  await expect(page.getByTestId("logic-body")).toHaveAttribute("inert", "");
  await expect(page.getByTestId("logic-body")).toHaveCSS("opacity", "0.5");
  load.open();
  await expect(page.getByTestId("node-31")).toBeVisible();
  await expect(page.getByTestId("logic-body")).not.toHaveAttribute("inert", "");
  await expect(page.getByTestId("node-11")).toHaveCount(0);
});

test("a change that finishes after switching repositories refreshes the new one", async ({
  page,
}) => {
  const save = gate();
  let gets600: number[] = [];
  await openLogic(page, {
    setup: async () => {
      gets600 = await stubTwoRepos(page);
      await page.route(/\/api\/backend\/dependencies$/, async (route) => {
        await save.opened;
        await route.fulfill({ status: 204 });
      });
    },
  });
  await drag(page, 11, "node-17");
  await page.getByLabel("Repository").selectOption("600");
  await expect(page.getByTestId("node-31")).toBeVisible();
  expect(gets600.length).toBe(1);
  save.open();
  await expect.poll(() => gets600.length).toBe(2);
});

test("switching repository by a saved view or Back starts afresh", async ({ page }) => {
  await openLogic(page, { status: 409, setup: () => stubTwoRepos(page) });
  const dirty = async () => {
    await page.getByTestId("toggle-done").click();
    await page.getByTestId("node-12").click();
    await page.getByTestId("tie-2-3").focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("tie-remove").click();
    await expect(page.getByTestId("tie-error")).toBeVisible();
  };
  const expectFresh = async () => {
    await expect(page.getByTestId("tie-error")).toHaveCount(0);
    await expect(page.getByTestId("tie-popover")).toHaveCount(0);
    await expect(page.getByTestId("issue-detail-panel")).toHaveCount(0);
    await expect(page.getByTestId("toggle-done")).toHaveAttribute("aria-pressed", "false");
  };

  await dirty();
  const link = page.getByTestId("saved-view-link-9");
  await expect(link).toHaveAttribute("href", "/plan/logic?repo_id=600&types=bug");
  await link.click();
  await expect(page.getByTestId("node-31")).toBeVisible();
  await expect(link).toHaveClass(/text-\(--color-primary\)/);
  await expectFresh();

  await page.getByTestId("toggle-done").click();
  await page.goBack();
  await expect(page.getByTestId("node-11")).toBeVisible();
  await expectFresh();
});

test("a failing repository list shows the error, not an empty graph", async ({ page }) => {
  await page.route(/\/api\/backend\/repositories$/, (route) =>
    route.fulfill({ status: 500, json: { detail: "database is down" } }),
  );
  await page.route(/\/api\/backend\/views$/, (route) => route.fulfill({ json: [] }));
  await page.goto("/plan/logic");
  await expect(page.getByText("database is down")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("logic-empty")).toHaveCount(0);
});

/* ---- unblocked issues ---- */

const waited = {
  ...payload,
  nodes: [
    node(1, "ready", { unblocks: 1 }),
    node(2, "blocked"),
    node(3, "ready", { total_blockers: 1 }),
    node(4, "done"),
    node(6, "standalone"),
  ],
  ties: [tie(1, 2), tie(4, 3)],
  parents: [],
  longest_chain: [1, 2],
};

test("an issue whose blockers are all finished is listed under Unblocked", async ({ page }) => {
  await openLogic(page, { data: waited });
  const card = page.getByRole("region", { name: "Unblocked issues" });
  await expect(card).toContainText("Everything these waited on is finished");
  await expect(card.getByTestId("unblocked-13")).toBeVisible();
  await expect(page.getByTestId("node-13")).toHaveCount(0);
  await expect(page.getByTestId("standalone-13")).toHaveCount(0);
  await expect(page.getByTestId("logic-summary")).toContainText("2 ready");

  await page.getByTestId("toggle-done").click();
  await expect(page.getByTestId("node-13")).toBeVisible();
  await expect(page.getByTestId("tie-4-3")).toHaveCount(1);
  await expect(card).toHaveCount(0);
});

test("Unblocked issues filter, select and take drops like standalone ones", async ({ page }) => {
  const calls = await openLogic(page, { data: waited });
  await page.getByTestId("unblocked-13").click();
  await expect(page.getByTestId("unblocked-13")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("issue-detail-panel")).toBeVisible();
  await drag(page, 11, "unblocked-13");
  await expect.poll(() => calls).toEqual([added(1, 3)]);
  await openLogic(page, { data: waited, search: "&types=bug" });
  await expect(page.getByRole("region", { name: "Unblocked issues" })).toBeVisible();
  await expect(page.getByTestId("unblocked-13")).toHaveCount(0);
});

test("only unblocked issues left is not reported as having no dependencies", async ({ page }) => {
  await openLogic(page, {
    data: { ...waited, nodes: [waited.nodes[2], waited.nodes[3]], ties: [tie(4, 3)] },
  });
  await expect(page.getByTestId("unblocked-13")).toBeVisible();
  await expect(page.getByTestId("logic-empty")).toContainText("Nothing is waiting");
});

/* ---- errors, popover and stray pointers ---- */

for (const testId of ["node-12", "unblocked-13", "standalone-16"]) {
  test(`selecting ${testId} clears the error`, async ({ page }) => {
    // A tie added in IssueLens, so the popover offers to remove it.
    const data = { ...waited, ties: [tie(1, 2, { sources: ["user"] }), tie(4, 3)] };
    await openLogic(page, { data, status: 409 });
    await page.getByTestId("tie-1-2").focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("tie-remove").click();
    await expect(page.getByTestId("tie-error")).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByTestId(testId).click();
    await expect(page.getByTestId("tie-error")).toHaveCount(0);
  });
}

test("a change that fails after switching repository is still reported", async ({ page }) => {
  const save = gate();
  await openLogic(page, {
    setup: async () => {
      await stubTwoRepos(page);
      await page.route(/\/api\/backend\/dependencies$/, async (route) => {
        await save.opened;
        await route.fulfill({ status: 409, json: { detail: "this would make a loop" } });
      });
    },
  });
  await drag(page, 11, "node-17");
  await page.getByLabel("Repository").selectOption("600");
  await expect(page.getByTestId("node-31")).toBeVisible();
  save.open();
  await expect(page.getByTestId("tie-error")).toHaveText(
    "In octo/app: this would make a loop",
  );
  await page.getByTestId("node-31").click();
  await expect(page.getByTestId("tie-error")).toHaveCount(0);
});

for (const toggle of ["toggle-done", "toggle-implied"]) {
  test(`${toggle} closes the popover`, async ({ page }) => {
    await openLogic(page);
    await page.getByTestId("tie-7-8").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("tie-popover")).toBeVisible();
    await page.getByTestId(toggle).click();
    await expect(page.getByTestId("tie-popover")).toHaveCount(0);
  });
}

test("another pointer cannot move, cancel or finish a drag", async ({ page }) => {
  const calls = await openLogic(page);
  await grab(page, 11);
  await moveTo(page, "node-17");
  const other = await centre(page, "node-18");
  await page.evaluate(({ x, y }) => {
    const stray = { pointerId: 99, clientX: x, clientY: y };
    window.dispatchEvent(new PointerEvent("pointermove", { ...stray, buttons: 0 }));
    window.dispatchEvent(new PointerEvent("pointercancel", stray));
    window.dispatchEvent(new PointerEvent("pointerup", stray));
  }, other);
  await expect(page.getByTestId("tie-wire")).toBeVisible();
  expect(calls).toEqual([]);
  await page.mouse.up();
  await expect.poll(() => calls).toEqual([added(1, 7)]);
});

test("a failed background refresh keeps the graph and says so", async ({ page }) => {
  let failing = false;
  await openLogic(page, {
    setup: () =>
      page.route(/\/api\/backend\/repositories\/500\/dependencies$/, (route) =>
        failing
          ? route.fulfill({ status: 500, json: { detail: "database is down" } })
          : route.fulfill({ json: payload }),
      ),
  });
  await expect(page.getByTestId("node-11")).toBeVisible();
  failing = true;
  await drag(page, 11, "node-17");
  await expect(page.getByTestId("refresh-error")).toContainText("database is down", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("node-11")).toBeVisible();
  await expect(page.getByText("Backend unavailable")).toHaveCount(0);
});

for (const [mentionedIn, wording] of [
  ["#12", "Read from #12’s text:"],
  ["octo/other#4", "Read from octo/other#4’s text:"],
  [null, "Read from an issue’s text:"],
  [undefined, "Read from an issue’s text:"],
] as const) {
  test(`the popover names where the text came from (${mentionedIn})`, async ({ page }) => {
    const inferred = tie(1, 2, {
      sources: ["text"],
      excerpt: "Depends on: #11",
      mentioned_in: mentionedIn,
    });
    await openLogic(page, { data: { ...pair, ties: [inferred] } });
    await page.getByTestId("tie-1-2").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("tie-popover")).toContainText(wording);
  });
}

test("a dashed arrow is not hidden by a solid one on the same stretch", async ({ page }) => {
  await openLogic(page, {
    data: {
      ...payload,
      nodes: [node(1, "ready"), node(2, "blocked"), node(3, "blocked")],
      // Listed first, so that painting in list order would cover it.
      ties: [tie(1, 3, { sources: ["text"], excerpt: "Depends on: #11" }), tie(1, 2)],
      parents: [],
      longest_chain: [],
    },
  });
  await expect(page.getByTestId("tie-1-3")).toBeAttached();
  const painted = await page
    .getByTestId("lines-shown")
    .locator("path")
    .evaluateAll((paths) =>
      paths.map((p) => (p as SVGElement).dataset.casing ?? (p as SVGElement).dataset.line),
    );
  // Solid first, then the background that breaks it up, then the dashes.
  expect(painted).toEqual(["1-2", "1-3", "1-3"]);
  await expect(page.getByTestId("lines-shown").locator("[data-casing]")).toHaveAttribute(
    "stroke",
    "var(--color-surface)",
  );
});

/* ---- a confirm step never outlives the action it confirms ---- */

const linkedOnGitHub = {
  ...payload,
  ties: payload.ties.map((t) =>
    t.blocker_id === 2 && t.blocked_id === 3 ? { ...t, sources: ["github", "text"] } : t,
  ),
};

test("a confirm step is dropped when the tie turns out to be on GitHub", async ({ page }) => {
  let current: unknown = payload;
  const calls = await openLogic(page, {
    data: () => current,
    status: 409,
    setup: () =>
      page.route(/\/api\/backend\/dependencies\/2\/3\/github$/, (route) => {
        current = linkedOnGitHub;
        return route.fallback();
      }),
  });
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("tie-github").click();
  const at = await centre(page, "tie-github-confirm");
  await page.getByTestId("tie-github-confirm").click();
  await expect(page.getByTestId("tie-error")).toBeVisible();
  await expect(page.getByTestId("tie-github")).toHaveText("Remove from GitHub");
  await expect(page.getByTestId("tie-github-confirm")).toHaveCount(0);
  await page.mouse.click(at.x, at.y);
  expect(calls.map((call) => call.method)).toEqual(["PUT"]);
});

test("a refresh that changes what would be confirmed goes back a step", async ({ page }) => {
  let current: unknown = payload;
  const calls = await openLogic(page, { data: () => current });
  await page.getByTestId("tie-2-3").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("tie-github").click();
  await expect(page.getByTestId("tie-github-confirm")).toBeVisible();

  // Any saved change reloads the graph under the open popover.
  current = linkedOnGitHub;
  await drag(page, 11, "node-17");
  await expect(page.getByTestId("tie-github")).toHaveText("Remove from GitHub");
  await expect(page.getByTestId("tie-github-confirm")).toHaveCount(0);

  // And back again: the old confirm step must not return armed.
  current = payload;
  await drag(page, 11, "node-18");
  await expect(page.getByTestId("tie-github")).toHaveText("Add to GitHub");
  await expect(page.getByTestId("tie-github-confirm")).toHaveCount(0);
  expect(calls.map((call) => call.method)).toEqual(["POST", "POST"]);
});

/* ---- issues in other repositories ---- */

const elsewhere = { external_repo: "octo/other" };
const crossRepo = {
  ...payload,
  nodes: [
    node(1, "ready", { unblocks: 1 }),
    node(2, "blocked", { open_blockers: 3, total_blockers: 3 }),
    node(3, "external", { ...elsewhere, unblocks: 1 }),
    node(4, "done"),
    // Open elsewhere, and all that is known about it is finished.
    node(5, "external", { ...elsewhere, total_blockers: 1 }),
    node(6, "ready", { is_pull_request: true, unblocks: 1 }),
    node(7, "blocked", elsewhere),
  ],
  ties: [tie(1, 2), tie(3, 2), tie(4, 5), tie(6, 2), tie(1, 7)],
  parents: [],
  longest_chain: [1, 2],
};

test("another repository’s issue is never called ready, nor counted", async ({ page }) => {
  await openLogic(page, { data: crossRepo });
  const external = page.getByTestId("node-13");
  await expect(external).toHaveAttribute("data-state", "external");
  await expect(external).toContainText("Open in octo/other");
  await expect(external).not.toContainText("Ready");
  expect(await external.evaluate((el) => el.outerHTML)).not.toContain("--type-question");
  await expect(page.getByTestId("node-17")).toContainText("Waiting on 1");
  await expect(page.getByTestId("logic-summary")).toHaveText("1 ready · 1 waiting · 0 standalone");
  // With its finished blocker hidden it has no arrow, and it is not "Unblocked".
  await expect(page.getByTestId("node-15")).toHaveCount(0);
  await expect(page.getByTestId("unblocked-15")).toHaveCount(0);
  await page.getByTestId("toggle-done").click();
  await expect(page.getByTestId("node-15")).toBeVisible();
});

test("full view says how many ready issues it does not show", async ({ page }) => {
  await openLogic(page, { data: waited });
  const summary = page.getByTestId("logic-summary");
  await expect(summary).toContainText("2 ready · ");
  await page.getByTestId("toggle-full").click();
  await expect(summary).toContainText("2 ready (1 unblocked, not shown) · ");
  await page.getByTestId("toggle-done").click();
  await expect(summary).toContainText("2 ready · ");
});
