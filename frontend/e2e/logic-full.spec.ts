import { expect, test, type Page } from "@playwright/test";
import { waitForHydration } from "./helpers/hydration";

const node = (id: number, state: string) => ({
  issue_id: id,
  number: id + 100,
  title: `Issue ${id + 100}`,
  external_repo: null,
  is_pull_request: false,
  state,
  issue_type: "feature",
  readiness_score: 85,
  open_blockers: state === "blocked" ? 1 : 0,
  total_blockers: state === "blocked" ? 1 : 0,
  unblocks: 0,
});

const tie = (from: number, to: number) => ({
  blocker_id: from,
  blocked_id: to,
  sources: ["user"],
  excerpt: null,
  mentioned_in: null,
  loop: false,
  implied: false,
});

/** A chain of ten (wider than the window) whose first issue also blocks thirty more. */
const chain = Array.from({ length: 10 }, (_, i) => i + 1);
const fan = Array.from({ length: 30 }, (_, i) => i + 20);
const big = {
  nodes: [
    ...[...chain, ...fan].map((id) => node(id, id === 1 ? "ready" : "blocked")),
    node(50, "standalone"),
  ],
  ties: [...chain.slice(1).map((id) => tie(id - 1, id)), ...fan.map((id) => tie(1, id))],
  parents: [],
  longest_chain: chain,
  github_synced_at: "2026-12-23T00:00:00Z",
};

const small = {
  ...big,
  nodes: [node(1, "ready"), node(2, "blocked")],
  ties: [tie(1, 2)],
  longest_chain: [1, 2],
};

async function open(page: Page, { data = big as unknown, status = 204 } = {}) {
  const calls: unknown[] = [];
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
          name: "Other",
          view_kind: "logic",
          repository_id: 600,
          filters: { types: ["feature"], readiness: null },
          position: 0,
          created_at: "2026-12-23T00:00:00Z",
        },
      ],
    }),
  );
  await page.route(/\/api\/backend\/repositories\/(500|600)\/dependencies$/, (route) =>
    route.fulfill({ json: data }),
  );
  await page.route(/\/api\/backend\/dependencies(\/.*)?$/, (route) => {
    calls.push(route.request().postDataJSON());
    return status === 204
      ? route.fulfill({ status })
      : route.fulfill({ status, json: { detail: "this would make a loop" } });
  });
  await page.goto("/plan/logic?repo_id=500");
  await expect(page.getByTestId("node-101")).toBeVisible();
  return calls;
}

const view = (page: Page) => page.getByTestId("logic-view");
const button = (page: Page) => page.getByTestId("toggle-full");

async function enter(page: Page) {
  await button(page).click();
  await expect(view(page)).toHaveAttribute("data-full", "true");
}

const isFull = (page: Page, full: boolean) =>
  full
    ? expect(view(page)).toHaveAttribute("data-full", "true")
    : expect(view(page)).not.toHaveAttribute("data-full", "true");

/** Scroll and client sizes of the box the graph sits in. */
const stage = (page: Page) =>
  page.getByTestId("logic-stage").evaluate((box) => ({
    scrollWidth: box.scrollWidth,
    scrollHeight: box.scrollHeight,
    width: box.clientWidth,
    height: box.clientHeight,
  }));

const scaleOf = async (page: Page) =>
  (await page.getByTestId("node-101").boundingBox())!.width / 184;

async function centre(page: Page, testId: string) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function grab(page: Page, portNumber: number, target: string) {
  const from = await centre(page, `port-${portNumber}`);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const to = await centre(page, target);
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

/** A real click in the middle of an arrow between neighbouring columns. */
async function clickArrow(page: Page, key: string) {
  await page.getByTestId(`tie-${key}`).scrollIntoViewIfNeeded();
  const at = await centre(page, `tie-${key}`);
  await page.mouse.click(at.x, at.y);
}

test("the button covers the window in place, and leaves again", async ({ page }) => {
  await open(page);
  await expect(button(page)).toHaveAttribute("aria-pressed", "false");
  await page.getByTestId("logic-canvas").evaluate((el) => (el.dataset.mark = "kept"));
  await enter(page);
  await expect(button(page)).toHaveAttribute("aria-pressed", "true");
  await expect(button(page)).toHaveText("Exit full view");
  expect(await view(page).boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  await expect(page.getByTestId("logic-summary")).toBeInViewport();
  await expect(page.getByTestId("toggle-implied")).toBeInViewport();
  await expect(page.getByTestId("logic-canvas")).toHaveAttribute("data-mark", "kept");
  await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
  await button(page).click();
  await isFull(page, false);
  await expect(button(page)).toBeFocused();
  await expect(page.getByTestId("logic-canvas")).toHaveAttribute("data-mark", "kept");
  await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
  await expect(page.locator("[inert]")).toHaveCount(0);
});

test("Escape cancels a drag, then closes the popover, then leaves", async ({ page }) => {
  const calls = await open(page);
  await enter(page);
  await clickArrow(page, "3-4");
  await expect(page.getByTestId("tie-popover")).toBeVisible();
  // Left of the popover, so that it does not cover the dot.
  await grab(page, 101, "node-103");
  await expect(page.getByTestId("tie-wire")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tie-wire")).toHaveCount(0);
  await expect(page.getByTestId("tie-popover")).toBeVisible();
  await isFull(page, true);
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tie-popover")).toHaveCount(0);
  await isFull(page, true);
  await page.keyboard.press("Escape");
  await isFull(page, false);
  await expect(button(page)).toBeFocused();
  expect(calls).toEqual([]);
});

test("Escape closes a popover that has lost focus before leaving", async ({ page }) => {
  await open(page);
  await enter(page);
  await clickArrow(page, "3-4");
  await expect(page.getByTestId("tie-popover")).toBeVisible();
  await page.getByTestId("zoom-width").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tie-popover")).toHaveCount(0);
  await isFull(page, true);
});

test("Fit width is first, Fit all shows everything, 100% is unscaled", async ({ page }) => {
  await open(page);
  await enter(page);
  await expect(page.getByTestId("zoom-width")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scaleOf(page)).toBeLessThan(0.6);
  const fitted = await stage(page);
  expect(fitted.scrollWidth).toBeLessThanOrEqual(fitted.width);
  expect(fitted.scrollHeight).toBeGreaterThan(fitted.height);

  await page.getByTestId("zoom-all").click();
  await expect
    .poll(async () => {
      const box = await stage(page);
      return box.scrollWidth <= box.width && box.scrollHeight <= box.height;
    })
    .toBe(true);
  for (const id of [...chain, ...fan]) {
    await expect(page.getByTestId(`node-${id + 100}`)).toBeInViewport({ ratio: 0.99 });
  }
  await expect(page.getByTestId("node-101")).toHaveAttribute("title", "#101 Issue 101");

  await page.getByTestId("zoom-100").click();
  await expect.poll(() => scaleOf(page)).toBeCloseTo(1, 3);
});

test("a small graph is centred and not enlarged", async ({ page }) => {
  await open(page, { data: small });
  await enter(page);
  await page.getByTestId("zoom-all").click();
  expect(await scaleOf(page)).toBeCloseTo(1, 3);
  const canvas = (await page.getByTestId("logic-canvas").boundingBox())!;
  expect(Math.abs(canvas.x + canvas.width / 2 - 640)).toBeLessThan(20);
  expect(canvas.y).toBeGreaterThan(150);
});

test("the graph is refitted when the window or the layout changes", async ({ page }) => {
  await open(page);
  await enter(page);
  await expect.poll(() => scaleOf(page)).toBeLessThan(0.6);
  const before = await scaleOf(page);
  await page.setViewportSize({ width: 1800, height: 900 });
  await expect.poll(() => scaleOf(page)).toBeGreaterThan(before + 0.1);
  const fitted = await stage(page);
  expect(fitted.scrollWidth).toBeLessThanOrEqual(fitted.width);
});

test("arrows open and ties can be dragged while scaled", async ({ page }) => {
  const calls = await open(page);
  await enter(page);
  await page.getByTestId("zoom-all").click();
  await expect.poll(() => scaleOf(page)).toBeLessThan(0.6);
  await clickArrow(page, "3-4");
  const popover = page.getByTestId("tie-popover");
  await expect(popover).toContainText("#103 comes before #104");
  expect((await popover.boundingBox())!.width).toBeCloseTo(256, 0);
  await expect(popover).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Escape");
  expect((await page.getByTestId("port-105").boundingBox())!.width).toBeGreaterThan(7);
  await grab(page, 105, "node-107");
  await page.mouse.up();
  await expect.poll(() => calls).toEqual([{ blocker_id: 5, blocked_id: 7 }]);
});

test("the popover of the lowest arrow stays on screen", async ({ page }) => {
  await open(page);
  await enter(page);
  await page.getByTestId("zoom-all").click();
  const lowest = await page.evaluate(() =>
    [...document.querySelectorAll('[role="button"][data-testid^="tie-"]')]
      .map((el) => [el.getAttribute("data-testid")!, el.getBoundingClientRect().bottom] as const)
      .sort((a, b) => b[1] - a[1])[0][0],
  );
  await page.getByTestId(lowest).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tie-popover")).toBeInViewport({ ratio: 0.99 });
});

test("selection survives, with the issue panel over the graph", async ({ page }) => {
  await open(page);
  await page.getByTestId("node-102").click();
  await enter(page);
  const panel = view(page).getByTestId("issue-detail-panel");
  await expect(panel).toBeInViewport();
  await expect(page.getByTestId("issue-detail-panel")).toHaveCount(1);
  await expect(page.getByTestId("node-120")).toHaveAttribute("data-dim", "true");
  await panel.getByRole("button", { name: "← Close" }).click();
  await expect(panel).toHaveCount(0);
  await isFull(page, true);
  await page.getByTestId("zoom-all").click();
  await page.getByTestId("node-103").click();
  await expect(panel).toBeVisible();
  await button(page).click();
  await expect(page.getByTestId("node-103")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("issue-detail-panel")).toBeVisible();
  await expect(view(page).getByTestId("issue-detail-panel")).toHaveCount(0);
});

test("Tab stays in the full view", async ({ page }) => {
  await open(page, { data: small });
  await enter(page);
  await expect(page.getByTestId("standalone-list")).toHaveCount(1);
  const outside = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body) return null;
      return active.closest('[data-testid="logic-view"]') ? null : active.outerHTML.slice(0, 80);
    });
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press("Tab");
    expect(await outside()).toBeNull();
  }
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press("Shift+Tab");
    expect(await outside()).toBeNull();
  }
});

test("a rejected change is reported in full view", async ({ page }) => {
  await open(page, { data: small, status: 409 });
  await enter(page);
  await clickArrow(page, "1-2");
  await page.getByTestId("tie-remove").click();
  await expect(view(page).getByTestId("tie-error")).toHaveText("this would make a loop");
});

test("switching repository leaves full view and frees the page", async ({ page }) => {
  await open(page);
  await page.getByTestId("saved-view-link-9").click();
  await expect(page).toHaveURL(/repo_id=600/);
  await enter(page);
  await page.goBack();
  await expect(page).toHaveURL(/repo_id=500/);
  await isFull(page, false);
  await expect(page.locator("[inert]")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
});

test("navigating away does not scroll or focus the next page", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page);
  // Arrive from another route, so that Back leaves the Logic tab without a page load.
  await page.goto("/plan");
  await waitForHydration(page, "plan-tabs");
  await page.getByTestId("plan-tabs").locator('a[href="/plan/logic"]').click();
  await expect(page.getByTestId("node-101")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(200);
  // Not a real click, which would scroll the button into view first.
  await button(page).evaluate((el: HTMLElement) => el.click());
  await isFull(page, true);
  await page.evaluate(() => {
    const scrolls: unknown[][] = [];
    const original = window.scrollTo.bind(window);
    Object.assign(window, { scrolls });
    window.scrollTo = ((...args: [number, number]) => {
      scrolls.push(args);
      original(...args);
    }) as typeof window.scrollTo;
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByTestId("logic-view")).toHaveCount(0);
  const scrolls = await page.evaluate(() => (window as unknown as { scrolls: number[][] }).scrolls);
  expect(scrolls.filter((args) => args[1] === 200)).toEqual([]);
  await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
  await expect(page.locator("[inert]")).toHaveCount(0);
});

/* ---- where the popover opens ---- */

/** A point part of the way along an arrow, on screen. */
const along = (page: Page, key: string, fraction: number) =>
  page.getByTestId(`tie-${key}`).evaluate((el, at) => {
    const path = el as unknown as SVGPathElement;
    const point = path.getPointAtLength(path.getTotalLength() * at);
    const screen = point.matrixTransform(path.getScreenCTM()!);
    return { x: screen.x, y: screen.y };
  }, fraction);

const popoverCorner = async (page: Page) => {
  const box = (await page.getByTestId("tie-popover").boundingBox())!;
  return { x: box.x, y: box.y };
};

/** Scroll the graph so that an arrow sits near the top left of its box. */
const scrollNearTop = (page: Page, key: string) =>
  page.getByTestId(`tie-${key}`).evaluate((el) => {
    const stageBox = el.closest('[data-testid="logic-stage"]')!;
    const arrow = el.getBoundingClientRect();
    const box = stageBox.getBoundingClientRect();
    stageBox.scrollTop += arrow.top - box.top - 40;
    stageBox.scrollLeft += arrow.left - box.left - 100;
  });

test("a clicked arrow opens its popover at the click", async ({ page }) => {
  await open(page);
  await scrollNearTop(page, "3-4");
  for (const fraction of [0.3, 0.7]) {
    const at = await along(page, "3-4", fraction);
    await page.mouse.click(at.x, at.y);
    const corner = await popoverCorner(page);
    expect(Math.abs(corner.x - at.x)).toBeLessThan(3);
    expect(Math.abs(corner.y - at.y)).toBeLessThan(3);
    await page.keyboard.press("Escape");
  }
});

test("a popover opened near an edge stays in the window", async ({ page }) => {
  await open(page);
  await enter(page);
  // The last step is at the right edge, and Fit width leaves it there.
  await page.getByTestId("tie-9-10").scrollIntoViewIfNeeded();
  const at = await along(page, "9-10", 0.8);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId("tie-popover")).toBeInViewport({ ratio: 0.99 });
  expect((await popoverCorner(page)).x).toBeLessThan(at.x);
});

test("after the layout changes the popover goes back to its arrow", async ({ page }) => {
  await open(page);
  await scrollNearTop(page, "3-4");
  const at = await along(page, "3-4", 0.2);
  await page.mouse.click(at.x, at.y);
  const offset = async () => {
    const middle = await along(page, "3-4", 0.5);
    const corner = await popoverCorner(page);
    return Math.hypot(corner.x - middle.x, corner.y - middle.y);
  };
  expect(await offset()).toBeGreaterThan(5);
  await page.getByTestId("toggle-subissues").click();
  await expect.poll(offset).toBeLessThan(3);
});
