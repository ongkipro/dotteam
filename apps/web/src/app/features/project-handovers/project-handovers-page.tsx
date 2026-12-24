import type { Handover } from "@dotteam/shared/contracts/handovers";
import { Link, useMatches } from "@tanstack/react-router";
import { useId, useLayoutEffect, useState } from "react";
import { CustodyBadge, HandoverStatusBadge } from "@/components/coordination/handover-badges";
import { HandoverEscalationBadge } from "@/components/coordination/handover-escalation-badge";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { useProjectHandovers } from "../../api/handovers";
import { useProject } from "../../api/projects";
import { formatWibInstant } from "../../lib/format";
import { TOUCH_BUTTON } from "../task-detail/task-command-dialog";
import { CreateHandoverDialog } from "./create-handover-dialog";
import { HandoverDetailSheet } from "./handover-detail-sheet";
import { handoverRouteText, showsEscalation, taskCountText } from "./handover-display";

// Project Handovers tab (`ui.project-handovers`, TASK-090, AC-04, DEC-022,
// `B03-L2-08`, `B03-L2-09`): the project's cross-team handovers, newest
// first, each with its status, its custody (the server's `custodyTeam`, so
// the receiving team shows only after Acknowledge) and the escalation badge
// while an offer waits past 24 WIB working hours. A row opens the detail
// drawer (`?handover=<id>`), where the actions the server allows this viewer
// live. The project layout renders the neutral not-found for a hidden
// project, so this page never shows a hidden project's data.

/** `data-handovers-state` of the page `main`. */
export type ProjectHandoversState = "loading" | "error" | "empty" | "ready";

function WibTime({ instant }: { instant: string }) {
  return (
    <time dateTime={instant} className="tabular-nums">
      {formatWibInstant(instant)}
    </time>
  );
}

function HandoverRow({ projectId, handover }: { projectId: string; handover: Handover }) {
  return (
    <li data-handover-id={handover.id} data-handover-status={handover.status} className="flex flex-col gap-1.5 px-4 py-3">
      <Link
        to="/app/projects/$projectId/handovers"
        params={{ projectId }}
        search={{ handover: handover.id }}
        className="inline-flex min-h-11 items-center self-start rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
      >
        {handover.title}
      </Link>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <HandoverStatusBadge status={handover.status} />
        <CustodyBadge handover={handover} />
        {showsEscalation(handover) && handover.escalatedAt !== null ? (
          <HandoverEscalationBadge escalatedAt={handover.escalatedAt} />
        ) : null}
      </div>
      <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">
        {handoverRouteText(handover)} · {taskCountText(handover.taskCount)} ·{" "}
        {handover.offeredAt === null ? (
          <>
            Created <WibTime instant={handover.createdAt} />
          </>
        ) : (
          <>
            Offered <WibTime instant={handover.offeredAt} />
          </>
        )}
      </p>
    </li>
  );
}

/**
 * The handover list, mounted once the project has loaded: an unknown
 * project shows the layout's not-found, which would unmount (and abort) a
 * list read started alongside the project read.
 */
function HandoverList({
  projectId,
  onState,
}: {
  projectId: string;
  onState: (state: ProjectHandoversState) => void;
}) {
  const handovers = useProjectHandovers(projectId);
  const items = handovers.data?.pages.flatMap((page) => page.items) ?? [];
  let state: ProjectHandoversState;
  if (handovers.isPending) state = "loading";
  else if (handovers.isError && handovers.data === undefined) state = "error";
  else state = items.length === 0 ? "empty" : "ready";
  useLayoutEffect(() => onState(state), [onState, state]);

  if (state === "loading") {
    return <DataState state="loading" label="Loading handovers…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  }
  if (state === "error") {
    return (
      <DataState
        state="error"
        title="Handovers could not be loaded."
        onRetry={() => void handovers.refetch()}
        retrying={handovers.isFetching}
        className="py-0"
      />
    );
  }
  if (state === "empty") {
    return (
      <DataState
        state="empty"
        title="No handovers yet"
        description="A handover passes work from one participating team to another. The sending team keeps custody until the receiving team acknowledges it."
        className="py-0"
      />
    );
  }
  return (
    <>
      <ul data-slot="handover-list" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-background">
        {items.map((handover) => (
          <HandoverRow key={handover.id} projectId={projectId} handover={handover} />
        ))}
      </ul>
      {handovers.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          className={`${TOUCH_BUTTON} self-start`}
          disabled={handovers.isFetchingNextPage}
          onClick={() => void handovers.fetchNextPage()}
        >
          {handovers.isFetchingNextPage ? "Loading more…" : "Load older handovers"}
        </Button>
      ) : null}
      {handovers.isFetchNextPageError ? (
        <p role="alert" className="text-sm text-danger-text">
          Older handovers could not be loaded. Try again.
        </p>
      ) : null}
    </>
  );
}

export function ProjectHandoversPage({
  projectId,
  handoverId,
  onOpenHandover,
  onCloseHandover,
}: {
  projectId: string;
  /** The `?handover=` value (the open drawer). */
  handoverId: string | undefined;
  onOpenHandover: (handoverId: string) => void;
  onCloseHandover: () => void;
}) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const project = useProject(projectId);
  const projectKnown = project.data !== undefined;
  const [listState, setListState] = useState<ProjectHandoversState>("loading");
  const [notice, setNotice] = useState("");
  const listHeadingId = useId();

  let state: ProjectHandoversState;
  if (!projectKnown) state = project.isError ? "error" : "loading";
  else state = listState;

  const closed = project.data?.lifecycle === "completed" || project.data?.lifecycle === "canceled";
  const teams = project.data?.teams ?? [];
  let createGate: "open" | "closed" | "one-team" | "unknown" = "unknown";
  if (projectKnown) createGate = closed ? "closed" : teams.length < 2 ? "one-team" : "open";

  let content;
  if (projectKnown) {
    content = <HandoverList projectId={projectId} onState={setListState} />;
  } else if (project.isError) {
    content = (
      <DataState
        state="error"
        title="Handovers could not be loaded."
        onRetry={() => void project.refetch()}
        retrying={project.isFetching}
        className="py-0"
      />
    );
  } else {
    content = <DataState state="loading" label="Loading handovers…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  }

  return (
    <main data-route-id={routeId} data-handovers-state={state} className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6">
      <div className="flex w-full max-w-5xl flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <p data-slot="handovers-project-name" className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
              {project.data?.name ?? "\u00a0"}
            </p>
            <h1 className="text-2xl leading-8 font-semibold text-foreground">Handovers</h1>
          </div>
          {createGate === "open" ? (
            <CreateHandoverDialog
              projectId={projectId}
              teams={teams}
              onCreated={(handover) => {
                setNotice("Handover saved as a draft.");
                onOpenHandover(handover.id);
              }}
            />
          ) : null}
        </div>
        {createGate === "closed" || createGate === "one-team" ? (
          <p data-slot="handovers-create-gate" data-gate={createGate} className="text-sm text-text-secondary">
            {createGate === "closed"
              ? "This project is closed, so no new handovers can be drafted."
              : "Handovers need two participating teams; this project has one."}
          </p>
        ) : null}
        <p role="status" data-slot="handovers-notice" className={notice === "" ? "sr-only" : "text-sm text-text-secondary"}>
          {notice}
        </p>
        <section aria-labelledby={listHeadingId} className="flex flex-col gap-3">
          <h2 id={listHeadingId} className="sr-only">
            All handovers
          </h2>
          {content}
        </section>
      </div>
      {projectKnown ? <HandoverDetailSheet handoverId={handoverId} onClose={onCloseHandover} onNotice={setNotice} /> : null}
    </main>
  );
}
