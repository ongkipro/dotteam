import type { ShareLinkView, ShareLinkViewStatus } from "@dotteam/shared/contracts/client-journey";
import { createColumnHelper } from "@tanstack/react-table";
import { useMemo } from "react";
import { StatusDot, type StatusDotTone } from "@/components/coordination/status-dot";
import { DataTable } from "@/components/data-table/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatWibInstant } from "../../lib/format";
import { useShellTier } from "../shell/use-shell-tier";
import { expiryCountdown, tableOrder } from "./sharing-logic";

// Share links of one project: a table from 768 px, cards below. No row ever
// carries a link address; the API does not store one. Status is a dot plus
// text. Rotate needs a usable ordinary link on a project that is not archived
// (a Final Handover link stays on its frozen version); Revoke stays available
// for everything not revoked yet, expired links included, because they hold a
// link slot.

export type LinkAction = "rotate" | "revoke";
export type OnLinkAction = (action: LinkAction, link: ShareLinkView, trigger: HTMLElement) => void;

const STATUS: Readonly<Record<ShareLinkViewStatus, { label: string; tone: StatusDotTone }>> = {
  active: { label: "Active", tone: "success" },
  expired: { label: "Expired", tone: "warning" },
  revoked: { label: "Revoked", tone: "neutral" },
};

function LinkStatus({ link }: { link: ShareLinkView }) {
  const { label, tone } = STATUS[link.status];
  return (
    <span data-link-status={link.status} className="flex flex-col items-start gap-1">
      <span className="inline-flex items-center gap-2">
        <StatusDot tone={tone} />
        {label}
      </span>
      {link.finalHandover ? (
        <Badge variant="outline" data-slot="final-handover-badge">
          Final Handover
        </Badge>
      ) : null}
      {link.finalHandover && link.pinnedPubVersion !== null ? (
        <span className="text-xs text-text-secondary">Frozen on version {link.pinnedPubVersion}</span>
      ) : null}
    </span>
  );
}

function LinkExpiry({ link }: { link: ShareLinkView }) {
  if (link.expiresAt === null) return <span className="text-text-secondary">No expiry</span>;
  return (
    <span className="flex flex-col gap-0.5">
      {link.status === "active" ? (
        <span data-slot="expiry-countdown">{expiryCountdown(link.expiresAt, Date.now())}</span>
      ) : null}
      <time dateTime={link.expiresAt} className="text-xs text-text-secondary tabular-nums">
        {formatWibInstant(link.expiresAt)}
      </time>
    </span>
  );
}

function LinkCreated({ link }: { link: ShareLinkView }) {
  return (
    <span className="flex flex-col gap-0.5">
      <time dateTime={link.createdAt} className="tabular-nums">
        {formatWibInstant(link.createdAt)}
      </time>
      <span className="text-xs text-text-secondary [overflow-wrap:anywhere]">by {link.createdBy.name}</span>
    </span>
  );
}

function LinkActions({
  link,
  canRotate,
  onAction,
  className,
}: {
  link: ShareLinkView;
  canRotate: boolean;
  onAction: OnLinkAction;
  className?: string;
}) {
  if (link.status === "revoked") return null;
  const actions: { action: LinkAction; label: string }[] = [
    ...(canRotate && link.status === "active" && !link.finalHandover
      ? [{ action: "rotate" as const, label: "Rotate" }]
      : []),
    { action: "revoke", label: "Revoke" },
  ];
  return (
    <div className={cn("flex gap-2", className)}>
      {actions.map(({ action, label }) => (
        <Button
          key={action}
          type="button"
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          aria-label={`${label} ${link.label}`}
          className={cn("max-md:h-11 max-md:flex-1", action === "revoke" && "text-danger-text hover:text-danger-hover")}
          onClick={(event) => onAction(action, link, event.currentTarget)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

const column = createColumnHelper<ShareLinkView>();
const CELL = "align-top whitespace-normal";

function linkColumns(canRotate: boolean, onAction: OnLinkAction) {
  return [
    column.accessor("label", {
      id: "label",
      header: "Label",
      cell: (info) => <span className="font-medium [overflow-wrap:anywhere]">{info.getValue()}</span>,
      meta: { cellClassName: CELL },
    }),
    column.accessor("createdAt", {
      id: "created",
      header: "Created",
      cell: (info) => <LinkCreated link={info.row.original} />,
      meta: { headClassName: "w-[21%]", cellClassName: CELL },
    }),
    column.accessor("expiresAt", {
      id: "expiry",
      header: "Expiry",
      cell: (info) => <LinkExpiry link={info.row.original} />,
      meta: { headClassName: "w-[20%]", cellClassName: CELL },
    }),
    column.accessor("status", {
      id: "status",
      header: "Status",
      cell: (info) => <LinkStatus link={info.row.original} />,
      meta: { headClassName: "w-[18%]", cellClassName: CELL },
    }),
    column.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: (info) => (
        <LinkActions link={info.row.original} canRotate={canRotate} onAction={onAction} className="justify-end" />
      ),
      meta: { headClassName: "w-44", cellClassName: CELL },
    }),
  ];
}

export function ShareLinkTable({
  links,
  canRotate,
  onAction,
}: {
  links: readonly ShareLinkView[];
  /** The project takes new links (not archived). */
  canRotate: boolean;
  /** Must be stable: new columns remount every cell, and a dialog could not return focus to its button. */
  onAction: OnLinkAction;
}) {
  const mobile = useShellTier() === "tabs";
  const columns = useMemo(() => linkColumns(canRotate, onAction), [canRotate, onAction]);
  const ordered = tableOrder(links);
  if (!mobile) {
    return (
      <DataTable
        label="Share links"
        columns={columns}
        data={ordered}
        getRowId={(link) => link.id}
      />
    );
  }
  return (
    <ul aria-label="Share links" className="divide-y divide-border rounded-lg border border-border">
      {ordered.map((link) => (
        <li key={link.id} data-row-id={link.id} className="flex flex-col gap-3 p-4 text-sm">
          <span className="text-base font-medium [overflow-wrap:anywhere]">{link.label}</span>
          <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-2 [&_dt]:text-text-secondary">
            <dt>Status</dt>
            <dd>
              <LinkStatus link={link} />
            </dd>
            <dt>Expiry</dt>
            <dd>
              <LinkExpiry link={link} />
            </dd>
            <dt>Created</dt>
            <dd>
              <LinkCreated link={link} />
            </dd>
          </dl>
          <LinkActions link={link} canRotate={canRotate} onAction={onAction} />
        </li>
      ))}
    </ul>
  );
}
