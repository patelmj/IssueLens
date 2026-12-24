"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IssueDetailPanel } from "../../../components/issue-detail-panel";
import { RightRail } from "../../../components/right-rail";
import { sendJson } from "../../../lib/api";
import { matchesFilters, type MatrixFilters } from "../../../lib/matrix-filters";
import { useFullView } from "./full-view";
import { GraphStage } from "./graph-stage";
import { IssueList } from "./issue-list";
import { chainOf, type LogicLayout, type Point } from "./logic-layout";
import { anchorPoint } from "./logic-path";
import { tieKey, type LogicPayload } from "./logic-types";
import { LogicToolbar } from "./logic-toolbar";
import { buildView, isCounted, type ViewToggles } from "./logic-view";
import { TieWire, useTieDrag } from "./tie-drag";
import { TiePopover, type TieAction } from "./tie-popover";
import type { Zoom } from "./zoom";

/** The issue panel over the full view, with its margin. */
const PANEL_WIDTH = 346;

type TieChange = { action: "add" | TieAction; from: number; to: number };

function sendTieChange({ action, from, to }: TieChange): Promise<void> {
  const path = `/api/backend/dependencies/${from}/${to}`;
  if (action === "add") {
    return sendJson("/api/backend/dependencies", "POST", { blocker_id: from, blocked_id: to });
  }
  if (action === "remove") return sendJson(path, "DELETE");
  return sendJson(`${path}/github`, action === "link" ? "PUT" : "DELETE");
}

/**
 * The graph and issue lists of one repository. Mount it with the repository
 * id as its key, so selection, toggles and errors never carry over to another.
 */
export function LogicGraph({
  graph,
  filters,
  stale,
  onFailure,
  onClearFailure,
  notices,
}: {
  graph: LogicPayload;
  filters: MatrixFilters;
  /** Still showing the previous repository while the next one loads. */
  stale: boolean;
  /** A change was rejected. Called even if this graph is gone by then. */
  onFailure: (message: string) => void;
  onClearFailure: () => void;
  /** Messages to keep in sight, in full view too. */
  notices: ReactNode;
}) {
  const queryClient = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const [toggles, setToggles] = useState<ViewToggles>({
    showDone: false,
    showImplied: false,
    showSubIssues: false,
  });
  const [zoom, setZoom] = useState<Zoom>("width");
  /** Where the open popover was clicked, on the layout it was clicked on. */
  const [clicked, setClicked] = useState<{ at: Point; layout: LogicLayout } | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  /** Where focus goes once a change has closed the popover. */
  const refocus = useRef<{ tie: string; node: number } | null>(null);

  const change = useMutation({
    mutationFn: sendTieChange,
    onMutate: onClearFailure,
    // Set here, not on mutate(), so it still runs after a repository switch.
    onError: (error) => onFailure(error.message),
    onSettled: async (_data, error, { action, from, to }) => {
      await queryClient.invalidateQueries({ queryKey: ["dependencies"] });
      if (error || action === "add") return;
      const key = tieKey(from, to);
      refocus.current = { tie: key, node: to };
      setSelectedKey((current) => (current === key ? null : current));
    },
  });
  const { wire, startDrag } = useTieDrag(
    (from, to) => change.mutate({ action: "add", from, to }),
    change.isPending,
  );

  useEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    // Leave focus alone if the user has already moved it somewhere else.
    if (document.activeElement && document.activeElement !== document.body) return;
    const next =
      root.current?.querySelector<SVGElement>(`[data-testid="tie-${target.tie}"]`) ??
      root.current?.querySelector<HTMLElement>(`[data-logic-node="${target.node}"] button`);
    next?.focus();
  });

  const view = useMemo(() => buildView(graph, toggles), [graph, toggles]);

  const chainKeys = useMemo(
    () =>
      new Set(graph.longest_chain.slice(1).map((id, i) => tieKey(graph.longest_chain[i], id))),
    [graph.longest_chain],
  );
  const focus =
    selectedId != null && view.layout.positions.has(selectedId)
      ? chainOf(selectedId, view.arrows)
      : null;

  const openTie = view.ties.find(
    (tie) => tieKey(tie.blocker_id, tie.blocked_id) === selectedKey,
  );
  const openFrom = openTie && view.layout.positions.get(openTie.blocker_id);
  const openTo = openTie && view.layout.positions.get(openTie.blocked_id);
  // At the click while the graph stays as it was, else on the arrow itself.
  const anchor =
    openFrom && openTo
      ? clicked?.layout === view.layout
        ? clicked.at
        : anchorPoint(openFrom, openTo, view.layout.routes.get(selectedKey!))
      : null;

  const closeTie = () => {
    root.current?.querySelector<SVGElement>(`[data-testid="tie-${selectedKey}"]`)?.focus();
    setSelectedKey(null);
  };

  const {
    full,
    frame,
    button: fullButton,
    toggle: toggleScreen,
  } = useFullView({ popoverOpen: openTie != null, closePopover: closeTie });
  const toggleFull = () => {
    setZoom("width");
    toggleScreen();
  };
  const toggle = (name: keyof ViewToggles) => {
    // These change which arrows exist, so an open popover may lose its own.
    if (name !== "showSubIssues") setSelectedKey(null);
    setToggles({ ...toggles, [name]: !toggles[name] });
  };
  const selectNode = (id: number | null) => {
    onClearFailure();
    setSelectedId(id);
  };
  const listProps = {
    selectedId,
    dropTarget: wire?.over ?? null,
    onSelect: selectNode,
    onStartDrag: startDrag,
  };
  const panel =
    selectedId != null ? (
      <div className="rail-slide-in">
        <IssueDetailPanel
          issueId={selectedId}
          backLabel="← Close"
          onBack={() => setSelectedId(null)}
        />
      </div>
    ) : null;

  return (
    <div
      ref={root}
      inert={stale}
      className={`flex flex-col gap-4 transition-opacity duration-150 ${stale ? "opacity-50" : ""}`}
      data-testid="logic-body"
    >
      <div
        ref={frame}
        data-testid="logic-view"
        data-full={full ? "true" : undefined}
        className={
          full
            ? "fixed inset-0 z-40 flex flex-col gap-3 bg-(--color-bg) p-3"
            : "flex flex-col gap-4"
        }
      >
        {notices}
        <LogicToolbar
          graph={graph}
          unshownReady={full ? view.unblocked.filter(isCounted).length : 0}
          toggles={toggles}
          onToggle={toggle}
          full={full}
          fullDisabled={!full && !view.inGraph.length}
          fullButton={fullButton}
          onToggleFull={toggleFull}
          zoom={zoom}
          onZoom={setZoom}
        />
        <div className={full ? "relative flex min-h-0 flex-1 flex-col" : undefined}>
          <GraphStage
            full={full}
            zoom={zoom}
            covered={selectedId != null ? PANEL_WIDTH : 0}
            canvas={{
              nodes: view.inGraph,
              ties: view.ties,
              subIssues: view.subIssues,
              layout: view.layout,
              chainKeys,
              focus,
              matches: (node) => matchesFilters(node, filters),
              selectedId,
              selectedTie: selectedKey,
              onSelectNode: (id) => {
                setSelectedKey(null);
                selectNode(id);
              },
              dropTarget: wire?.over ?? null,
              onStartDrag: startDrag,
            }}
            onSelectTie={(tie, at) => {
              onClearFailure();
              setClicked(at ? { at, layout: view.layout } : null);
              setSelectedKey(tieKey(tie.blocker_id, tie.blocked_id));
            }}
            popover={
              openTie && anchor
                ? {
                    anchor,
                    render: (at, scale) => (
                      <TiePopover
                        key={selectedKey}
                        tie={openTie}
                        blocker={view.byId.get(openTie.blocker_id)!}
                        blocked={view.byId.get(openTie.blocked_id)!}
                        at={at}
                        scale={scale}
                        busy={change.isPending}
                        onAction={(action) =>
                          change.mutate({
                            action,
                            from: openTie.blocker_id,
                            to: openTie.blocked_id,
                          })
                        }
                        onClose={closeTie}
                      />
                    ),
                  }
                : null
            }
            empty={
              <div className="px-6 py-12 text-center" data-testid="logic-empty">
                <div className="text-sm font-medium">
                  {view.unblocked.length ? "Nothing is waiting" : "No dependencies found"}
                </div>
                <div className="pt-1.5 text-(--color-text-muted)">
                  Write “Depends on #12” in an issue, or link issues on GitHub, and they’ll
                  show up here.
                </div>
              </div>
            }
            hint={
              <>
                Drag from an issue’s dot to the issue that has to wait for it. Click an arrow
                to see where it came from. Dashed arrows were read from issue text.
                {graph.github_synced_at ? null : " GitHub links appear after the next sync."}
              </>
            }
          />
          {full && panel ? (
            <div className="absolute top-2 right-2 z-30 w-[330px]">{panel}</div>
          ) : null}
        </div>
      </div>

      {/* Covered by the full view, so out of reach while it is open. */}
      <div className="flex flex-col gap-4" inert={full}>
        {view.unblocked.length ? (
          <IssueList
            title="Unblocked"
            label="Unblocked issues"
            subtitle="Everything these waited on is finished"
            testId="unblocked"
            nodes={view.unblocked.filter((node) => matchesFilters(node, filters))}
            {...listProps}
          />
        ) : null}

        <IssueList
          title="Standalone"
          label="Standalone issues"
          subtitle="No ties, so these can be done in any order"
          testId="standalone"
          nodes={view.standalone.filter((node) => matchesFilters(node, filters))}
          {...listProps}
        />
      </div>

      {wire ? <TieWire wire={wire} /> : null}

      {!full && panel ? <RightRail>{panel}</RightRail> : null}
    </div>
  );
}
