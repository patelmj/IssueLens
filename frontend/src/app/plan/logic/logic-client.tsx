"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { FilterChips } from "../../../components/filter-chips";
import { SaveViewButton } from "../../../components/save-view";
import { getJson } from "../../../lib/api";
import {
  filtersToSearch,
  hasActiveFilters,
  parseFilters,
  type MatrixFilters,
} from "../../../lib/matrix-filters";
import { card } from "../../../lib/ui";
import { PlanTabs } from "../plan-tabs";
import { LogicGraph } from "./logic-graph";
import type { LogicPayload } from "./logic-types";

type Repo = { id: number; full_name: string };

const EMPTY: LogicPayload = {
  nodes: [],
  ties: [],
  parents: [],
  longest_chain: [],
  github_synced_at: null,
};

export function LogicClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const {
    data: repos,
    error: reposError,
    isPending: reposPending,
  } = useQuery({
    queryKey: ["repositories"],
    queryFn: () => getJson<Repo[]>("/api/backend/repositories"),
  });
  const repoParam = searchParams.get("repo_id");
  const repoId = repoParam ? Number(repoParam) : (repos?.[0]?.id ?? null);
  const filters = parseFilters(searchParams);

  /** The last rejected change. Kept here so a repository switch cannot lose it. */
  const [failedChange, setFailedChange] = useState<{ repoId: number; message: string } | null>(
    null,
  );
  const [shownRepoId, setShownRepoId] = useState(repoId);
  // Switching clears the message; one that arrives afterwards still shows.
  if (shownRepoId !== repoId) {
    setShownRepoId(repoId);
    setFailedChange(null);
  }
  const clearFailure = useCallback(() => setFailedChange(null), []);

  const { data, error, isPending, isPlaceholderData } = useQuery({
    queryKey: ["dependencies", repoId],
    queryFn: () => getJson<LogicPayload>(`/api/backend/repositories/${repoId}/dependencies`),
    enabled: repoId != null,
    placeholderData: keepPreviousData,
  });
  const failure = error ?? (repos ? null : reposError);
  const failedRepo =
    failedChange && failedChange.repoId !== repoId
      ? repos?.find((repo) => repo.id === failedChange.repoId)?.full_name
      : null;

  const notices = (
    <>
      {failedChange ? (
        <div role="alert" className="text-(--color-danger)" data-testid="tie-error">
          {failedRepo ? `In ${failedRepo}: ` : ""}
          {failedChange.message}
        </div>
      ) : null}
      {failure && data ? (
        <div role="status" className="text-(--color-text-muted)" data-testid="refresh-error">
          Couldn’t refresh: {failure.message}. Showing what was loaded before.
        </div>
      ) : null}
    </>
  );
  const loading = reposPending || (repoId != null && isPending);
  const unavailable = !loading && failure && !data;
  const noRepos = !loading && !unavailable && repos && repos.length === 0;

  const navigateWith = (nextRepoId: number | null, next: MatrixFilters) => {
    const search = filtersToSearch(nextRepoId, next);
    router.replace(search ? `/plan/logic?${search}` : "/plan/logic", { scroll: false });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="logic-content">
      <div className="flex items-baseline gap-3">
        <h1 className="text-lg font-semibold tracking-[-0.01em]">Plan</h1>
        <span className="text-(--color-text-muted)">What has to happen before what</span>
        <div className="grow" />
        <PlanTabs />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Repository"
          className="rounded-lg border border-(--color-border) bg-(--color-surface) px-2.5 py-1.5"
          value={repoId ?? ""}
          onChange={(e) => navigateWith(Number(e.target.value), filters)}
        >
          {(repos ?? []).map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.full_name}
            </option>
          ))}
        </select>
        <FilterChips filters={filters} onChange={(next) => navigateWith(repoId, next)} />
        <SaveViewButton
          viewKind="logic"
          repositoryId={repoId}
          canSave={repoId != null && hasActiveFilters(filters)}
          filters={{ types: filters.types, readiness: filters.readiness }}
        />
      </div>

      {/* The graph shows these itself, so that full view does not hide them. */}
      {loading || unavailable || noRepos ? notices : null}

      {loading ? (
        <div className={`${card} px-6 py-16 text-center text-(--color-text-muted)`}>
          Loading dependencies…
        </div>
      ) : unavailable ? (
        <div className={`${card} px-6 py-16 text-center`}>
          <div className="text-sm font-medium">Backend unavailable</div>
          <div className="pt-1.5 text-(--color-text-muted)">{failure?.message}</div>
        </div>
      ) : noRepos ? (
        <div className={`${card} flex flex-col items-center gap-1.5 px-6 py-16 text-center`}>
          <div className="text-sm font-medium">No repositories connected</div>
          <Link className="pt-2 text-(--color-primary) hover:underline" href="/repositories">
            Go to Repositories →
          </Link>
        </div>
      ) : (
        <LogicGraph
          key={repoId}
          graph={data ?? EMPTY}
          filters={filters}
          stale={isPlaceholderData}
          onFailure={(message) => {
            if (repoId != null) setFailedChange({ repoId, message });
          }}
          onClearFailure={clearFailure}
          notices={notices}
        />
      )}
    </div>
  );
}
