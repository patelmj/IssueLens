"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { getJson, sendJson } from "../../lib/api";
import { relativeTime } from "../../lib/time";
import { card, btn } from "../../lib/ui";

type Repo = {
  id: number;
  full_name: string;
  private: boolean;
  open_issues_count: number;
  last_synced_at: string | null;
  sync_finished_at: string | null;
  sync_status: "idle" | "syncing" | "error";
  sync_error: string | null;
  visible: boolean;
};

const STATUS_DOT: Record<Repo["sync_status"], string> = {
  idle: "bg-(--color-text-muted)",
  syncing: "bg-(--color-primary)",
  error: "bg-(--color-danger)",
};

const ALL_REPOS_KEY = ["repositories", "all"] as const;

const SYNC_POLL_MS = 1000;
const SYNC_TIMEOUT_MS = 120_000;
const JUST_FINISHED_MS = 60_000;

const fetchAllRepos = () =>
  getJson<Repo[]>("/api/backend/repositories?include_hidden=true");

/** Request a sync and poll until a run finishes, so a queued job still reads as in progress. */
async function syncAndWait(repoId: number, onPoll: (repos: Repo[]) => void): Promise<void> {
  const { queued, sync_finished_at: previousFinish } = await getJson<{
    queued: boolean;
    sync_finished_at: string | null;
  }>(`/api/backend/repositories/${repoId}/sync`, { method: "POST" });
  const deadline = Date.now() + SYNC_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SYNC_POLL_MS));
    const repos = await fetchAllRepos();
    onPoll(repos);
    const repo = repos.find((r) => r.id === repoId);
    if (!repo || repo.sync_finished_at !== previousFinish) return;
    // Not queued because the current job already saved its issues and is wrapping up.
    const justFinished =
      repo.sync_finished_at !== null &&
      Date.now() - new Date(repo.sync_finished_at).getTime() < JUST_FINISHED_MS;
    if (!queued && repo.sync_status !== "syncing" && justFinished) return;
  }
  throw new Error("Sync hasn't finished yet. Check that the worker is running.");
}

function RepoRow({
  repo,
  visibilityPending,
  onToggleVisibility,
}: {
  repo: Repo;
  visibilityPending: boolean;
  onToggleVisibility: () => void;
}) {
  const queryClient = useQueryClient();
  const sync = useMutation({
    mutationFn: () =>
      syncAndWait(repo.id, (repos) => queryClient.setQueryData(ALL_REPOS_KEY, repos)),
    // Synced issues feed every other view, so refresh them all.
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const status = sync.isPending ? "syncing" : repo.sync_status;
  const errorMessage =
    sync.error?.message ?? (status === "error" ? repo.sync_error : null);

  return (
    <li
      data-testid={`repo-card-${repo.id}`}
      className={`${card} flex items-center gap-3 px-4 py-3`}
    >
      <span
        className={`inline-block h-2 w-2 rounded-full ${STATUS_DOT[status]}`}
        title={`Sync status: ${status}`}
      />
      <span
        className={`font-medium ${repo.visible ? "" : "text-(--color-text-muted)"}`}
      >
        {repo.full_name}
      </span>
      {repo.private ? (
        <span className="rounded-full border border-(--color-border) px-1.5 text-[10px] text-(--color-text-muted)">
          private
        </span>
      ) : null}
      {!repo.visible ? (
        <span
          data-testid={`hidden-pill-${repo.id}`}
          className="rounded-full border border-(--color-border) px-1.5 text-[10px] text-(--color-text-muted)"
        >
          hidden
        </span>
      ) : null}
      <span className="text-(--color-text-muted)">
        {repo.open_issues_count} open issues
      </span>
      <div className="grow" />
      {errorMessage ? (
        <span className="max-w-xs truncate text-(--color-danger)" title={errorMessage}>
          {errorMessage}
        </span>
      ) : null}
      <span className="text-(--color-text-muted)">
        synced {relativeTime(repo.last_synced_at)}
      </span>
      <button
        type="button"
        data-testid={`visibility-toggle-${repo.id}`}
        aria-pressed={repo.visible}
        title={
          repo.visible
            ? "Hide this repository from selects and aggregate views (it keeps syncing)"
            : "Show this repository everywhere again"
        }
        className={btn}
        onClick={onToggleVisibility}
        disabled={visibilityPending}
      >
        {repo.visible ? "Hide" : "Show"}
      </button>
      <button
        type="button"
        className={btn}
        onClick={() => sync.mutate()}
        disabled={status === "syncing"}
      >
        {status === "syncing" ? "Syncing…" : "Sync"}
      </button>
    </li>
  );
}

export function RepositoriesClient() {
  const queryClient = useQueryClient();
  const [visibilityError, setVisibilityError] = useState<string | null>(null);
  const { data: repos, error, isPending } = useQuery({
    queryKey: ALL_REPOS_KEY,
    queryFn: fetchAllRepos,
    refetchInterval: (query) =>
      query.state.data?.some((r) => r.sync_status === "syncing") ? 3000 : false,
  });
  const refresh = useMutation({
    mutationFn: () =>
      getJson<Repo[]>("/api/backend/repositories/refresh", { method: "POST" }),
    onSuccess: (data) => {
      queryClient.setQueryData(ALL_REPOS_KEY, data);
      queryClient.invalidateQueries({ queryKey: ["repositories"], exact: true });
    },
  });
  const visibility = useMutation({
    mutationFn: ({ id, visible }: { id: number; visible: boolean }) =>
      sendJson<Repo>(`/api/backend/repositories/${id}`, "PATCH", { visible }),
    onMutate: () => setVisibilityError(null),
    onSuccess: (updated) => {
      queryClient.setQueryData<Repo[]>(ALL_REPOS_KEY, (old) =>
        old?.map((r) => (r.id === updated.id ? updated : r)),
      );
      queryClient.invalidateQueries({ queryKey: ["repositories"], exact: true });
      queryClient.invalidateQueries({ queryKey: ["overview-stats"] });
    },
    onError: (err) => setVisibilityError(err.message),
  });

  return (
    <div className="flex flex-col gap-4" data-testid="repositories-content">
      <div className="flex items-baseline gap-3">
        <h1 className="text-lg font-semibold tracking-[-0.01em]">Repositories</h1>
        <span className="text-(--color-text-muted)">Connected sources</span>
        <div className="grow" />
        <button
          type="button"
          className={btn}
          onClick={() => refresh.mutate()}
          disabled={refresh.isPending}
        >
          {refresh.isPending ? "Refreshing…" : "Refresh from GitHub"}
        </button>
      </div>

      {refresh.error ? (
        <div className={`${card} px-4 py-3 text-(--color-danger)`}>
          {refresh.error.message}
        </div>
      ) : null}
      {visibilityError ? (
        <div className={`${card} px-4 py-3 text-(--color-danger)`} data-testid="visibility-error">
          {visibilityError}
        </div>
      ) : null}

      {isPending ? (
        <div className={`${card} px-6 py-16 text-center text-(--color-text-muted)`}>
          Loading repositories…
        </div>
      ) : error ? (
        <div className={`${card} px-6 py-16 text-center`}>
          <div className="text-sm font-medium">Backend unavailable</div>
          <div className="pt-1.5 text-(--color-text-muted)">{error.message}</div>
        </div>
      ) : !repos || repos.length === 0 ? (
        <div className={`${card} flex flex-col items-center gap-1.5 px-6 py-16 text-center`}>
          <div className="text-sm font-medium">Connect GitHub</div>
          <div className="max-w-md text-(--color-text-muted)">
            Install your IssueLens GitHub App on the repositories you want to
            sync (see the README&apos;s &ldquo;GitHub App setup&rdquo;), then
            refresh. Repositories the App can reach will appear here.
          </div>
          <a
            className="pt-2 text-(--color-primary) hover:underline"
            href="https://github.com/settings/apps"
            target="_blank"
            rel="noreferrer"
          >
            Open GitHub App settings ↗
          </a>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {repos.map((repo) => (
            <RepoRow
              key={repo.id}
              repo={repo}
              visibilityPending={visibility.isPending}
              onToggleVisibility={() =>
                visibility.mutate({ id: repo.id, visible: !repo.visible })
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
