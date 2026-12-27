import type { GithubMapping } from "@dotteam/shared/contracts/integrations";
import { createColumnHelper } from "@tanstack/react-table";
import { useMemo } from "react";
import { StatusDot } from "@/components/coordination/status-dot";
import { DataTable } from "@/components/data-table/data-table";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useShellTier } from "../shell/use-shell-tier";
import { RepoFullName } from "./integration-dialog";
import {
  formatWebhookEventLabel,
  GITHUB_EVENT_DETAILS,
  GITHUB_OUTCOME_LABELS,
  splitWibInstant,
} from "./integration-logic";

// GitHub repository mapping table (`ui.integrations`, TASK-130, B05-L2-02,
// B05-L2-06): `DataTable` from 1024 px, stacked cards below. Never shows a
// green "Connected" badge: only honest Active/Revoked status and the last
// verified delivery (or "No verified deliveries yet").

function WibInstantText({ instant, className }: { instant: string; className?: string }) {
  const { date, time } = splitWibInstant(instant);
  return (
    <time dateTime={instant} className={className}>
      {date}
      {time ? (
        <>
          {" "}
          <span className="whitespace-nowrap">{time}</span>
        </>
      ) : null}
    </time>
  );
}

export type GithubMappingAction = "reveal-secret" | "revoke";
export type OnGithubMappingAction = (
  action: GithubMappingAction,
  mapping: GithubMapping,
  trigger: HTMLElement,
) => void;

function MappingStatus({ mapping }: { mapping: GithubMapping }) {
  if (mapping.status === "revoked") {
    return (
      <span data-mapping-status="revoked" className="flex flex-col items-start gap-0.5">
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          <StatusDot tone="neutral" />
          Revoked
        </span>
        {mapping.revokedAt !== null ? (
          <WibInstantText instant={mapping.revokedAt} className="text-xs text-text-secondary tabular-nums" />
        ) : null}
        {mapping.revokeReason ? (
          <span className="text-xs break-words text-text-secondary [overflow-wrap:anywhere]">
            {mapping.revokeReason}
          </span>
        ) : null}
      </span>
    );
  }
  return (
    <span data-mapping-status="active" className="inline-flex items-center gap-2 whitespace-nowrap">
      <StatusDot tone="info" />
      Active
    </span>
  );
}

function MappingLastDelivery({ mapping }: { mapping: GithubMapping }) {
  const delivery = mapping.lastDelivery;
  if (delivery === null) {
    return <span className="text-text-secondary">No verified deliveries yet</span>;
  }
  const outcome = GITHUB_OUTCOME_LABELS[delivery.outcome];
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-foreground">
        {formatWebhookEventLabel(delivery.event)} · {outcome}
      </span>
      <WibInstantText instant={delivery.receivedAt} className="text-xs text-text-secondary tabular-nums" />
    </span>
  );
}

function MappingEvents({ mapping }: { mapping: GithubMapping }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {mapping.allowedEvents.map((event) => (
        <li
          key={event}
          className="rounded-sm border border-border bg-surface px-1.5 py-0.5 text-xs text-text-secondary"
        >
          {GITHUB_EVENT_DETAILS[event].label}
        </li>
      ))}
    </ul>
  );
}

function MappingActions({
  mapping,
  onAction,
  stacked = false,
}: {
  mapping: GithubMapping;
  onAction: OnGithubMappingAction;
  stacked?: boolean;
}) {
  if (mapping.status !== "active") return null;
  return (
    <div className={cn("flex gap-2", stacked ? "flex-wrap" : "justify-end")}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        aria-label={`Reveal secret for ${mapping.repoFullName}`}
        className={stacked ? "h-11 flex-1 md:flex-none" : undefined}
        onClick={(event) => onAction("reveal-secret", mapping, event.currentTarget)}
      >
        Reveal secret
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        aria-label={`Revoke ${mapping.repoFullName}`}
        className={cn(
          "text-danger-text hover:text-danger-hover",
          stacked && "h-11 flex-1 md:flex-none",
        )}
        onClick={(event) => onAction("revoke", mapping, event.currentTarget)}
      >
        Revoke
      </Button>
    </div>
  );
}

const column = createColumnHelper<GithubMapping>();
const CELL = "align-top whitespace-normal";

function mappingColumns(onAction: OnGithubMappingAction) {
  return [
    column.accessor("repoFullName", {
      id: "repository",
      header: "Repository",
      cell: (info) => (
        <RepoFullName name={info.getValue()} className="text-sm font-medium text-foreground" />
      ),
      meta: { cellClassName: CELL },
    }),
    column.accessor((row) => row.project.name, {
      id: "project",
      header: "Project",
      cell: (info) => (
        <span className="break-words text-foreground [overflow-wrap:anywhere]">{info.getValue()}</span>
      ),
      meta: { headClassName: "w-[15%]", cellClassName: CELL },
    }),
    column.accessor("allowedEvents", {
      id: "events",
      header: "Events",
      cell: (info) => <MappingEvents mapping={info.row.original} />,
      meta: { headClassName: "w-[11%]", cellClassName: CELL },
    }),
    column.accessor("lastDelivery", {
      id: "lastDelivery",
      header: "Last verified delivery",
      cell: (info) => <MappingLastDelivery mapping={info.row.original} />,
      meta: { headClassName: "w-[17%]", cellClassName: CELL },
    }),
    column.accessor("status", {
      id: "status",
      header: "Status",
      cell: (info) => (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="max-w-full">
            <MappingStatus mapping={info.row.original} />
          </div>
          <MappingActions mapping={info.row.original} onAction={onAction} />
        </div>
      ),
      meta: { headClassName: "w-[27%]", cellClassName: CELL },
    }),
  ];
}

export function GithubTable({
  mappings,
  onAction,
}: {
  mappings: readonly GithubMapping[];
  /** Must be stable so row cells keep their trigger refs for focus return. */
  onAction: OnGithubMappingAction;
}) {
  const desktop = useShellTier() === "sidebar";
  const columns = useMemo(() => mappingColumns(onAction), [onAction]);

  if (desktop) {
    return (
      <DataTable
        label="GitHub repositories"
        columns={columns}
        data={mappings as GithubMapping[]}
        getRowId={(mapping) => mapping.id}
      />
    );
  }

  return (
    <ul aria-label="GitHub repositories" className="divide-y divide-border rounded-lg border border-border">
      {mappings.map((mapping) => (
        <li key={mapping.id} data-mapping-id={mapping.id} className="flex flex-col gap-3 p-4 text-sm">
          <RepoFullName name={mapping.repoFullName} className="text-base font-medium text-foreground" />
          <dl className="grid grid-cols-[9.5rem_1fr] gap-x-3 gap-y-2 [&_dt]:text-text-secondary">
            <dt>Project</dt>
            <dd className="min-w-0 break-words text-foreground [overflow-wrap:anywhere]">{mapping.project.name}</dd>
            <dt>Status</dt>
            <dd className="min-w-0">
              <MappingStatus mapping={mapping} />
            </dd>
            <dt>Events</dt>
            <dd className="min-w-0">
              <MappingEvents mapping={mapping} />
            </dd>
            <dt>Last verified delivery</dt>
            <dd className="min-w-0">
              <MappingLastDelivery mapping={mapping} />
            </dd>
          </dl>
          <MappingActions mapping={mapping} onAction={onAction} stacked />
        </li>
      ))}
    </ul>
  );
}
