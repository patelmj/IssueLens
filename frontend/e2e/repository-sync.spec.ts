import { expect, test, type Page } from "@playwright/test";

const LONG_AGO = "2026-01-01T00:00:00Z";

type RepoState = {
  last_synced_at: string | null;
  sync_finished_at: string | null;
  sync_status: "idle" | "syncing" | "error";
  sync_error: string | null;
};

const idleRepo = (): RepoState => ({
  last_synced_at: LONG_AGO,
  sync_finished_at: LONG_AGO,
  sync_status: "idle",
  sync_error: null,
});

async function stubRepo(page: Page, state: RepoState) {
  const counter = { listCalls: 0 };
  await page.route(/\/api\/backend\/repositories(\?.*)?$/, (route) => {
    counter.listCalls += 1;
    return route.fulfill({
      json: [
        {
          id: 500,
          full_name: "octo/example",
          private: false,
          open_issues_count: 3,
          visible: true,
          ...state,
        },
      ],
    });
  });
  return counter;
}

async function stubSyncAccepted(page: Page, queued: boolean, state: RepoState) {
  await page.route(/\/api\/backend\/repositories\/500\/sync$/, (route) =>
    route.fulfill({
      status: 202,
      json: { queued, sync_finished_at: state.sync_finished_at },
    }),
  );
}

test("sync stays in progress while queued, then shows the new sync time", async ({ page }) => {
  const state = idleRepo();
  const counter = await stubRepo(page, state);
  await stubSyncAccepted(page, true, state);
  await page.goto("/repositories");
  const card = page.getByTestId("repo-card-500");
  await card.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(card.getByRole("button", { name: "Syncing…" })).toBeDisabled();

  // The worker is busy: the server still reports the old idle state.
  const callsAtClick = counter.listCalls;
  await expect.poll(() => counter.listCalls).toBeGreaterThan(callsAtClick + 1);
  await expect(card.getByRole("button", { name: "Syncing…" })).toBeDisabled();

  state.last_synced_at = state.sync_finished_at = new Date().toISOString();
  await expect(card.getByText("synced just now")).toBeVisible();
  await expect(card.getByRole("button", { name: "Sync", exact: true })).toBeEnabled();
});

test("a sync that fails on the server shows its error and keeps the last sync time", async ({ page }) => {
  const state = idleRepo();
  await stubRepo(page, state);
  await stubSyncAccepted(page, true, state);
  await page.goto("/repositories");
  const card = page.getByTestId("repo-card-500");
  await card.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(card.getByRole("button", { name: "Syncing…" })).toBeVisible();
  Object.assign(state, {
    sync_status: "error",
    sync_error: "GitHub said no",
    sync_finished_at: new Date().toISOString(),
  });
  await expect(card.getByText("GitHub said no")).toBeVisible();
  await expect(card.getByText("synced just now")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Sync", exact: true })).toBeEnabled();
});

test("a rejected sync request shows why", async ({ page }) => {
  await stubRepo(page, idleRepo());
  await page.route(/\/api\/backend\/repositories\/500\/sync$/, (route) =>
    route.fulfill({ status: 503, json: { detail: "GitHub App not configured" } }),
  );
  await page.goto("/repositories");
  const card = page.getByTestId("repo-card-500");
  await card.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(card.getByText("GitHub App not configured")).toBeVisible();
  await expect(card.getByRole("button", { name: "Sync", exact: true })).toBeEnabled();
});

test("clicking again as a sync wraps up does not hang", async ({ page }) => {
  const state = idleRepo();
  state.last_synced_at = state.sync_finished_at = new Date().toISOString();
  await stubRepo(page, state);
  await stubSyncAccepted(page, false, state);
  await page.goto("/repositories");
  const card = page.getByTestId("repo-card-500");
  await card.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(card.getByRole("button", { name: "Syncing…" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Sync", exact: true })).toBeEnabled();
});
