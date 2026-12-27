import type { PersonalAccessToken } from "@dotteam/shared/contracts/integrations";
import { createColumnHelper } from "@tanstack/react-table";
import { useMemo } from "react";
import { StatusDot } from "@/components/coordination/status-dot";
import { DataTable } from "@/components/data-table/data-table";
import { Button } from "@/components/ui/button";
import { useShellTier } from "../shell/use-shell-tier";
import { PAT_STATUS_DISPLAY, PAT_TRANSPORT_DETAILS, splitWibInstant } from "./integration-logic";

// Owner-only personal access token table (`ui.integrations`, TASK-130):
// `DataTable` from 1024 px (`sidebar` tier), stacked cards below so phones
// and tablets never scroll horizontally. Every row carries only the display
// prefix (`dtp_` + 8 chars), never a hash or plaintext.

export type OnRevokeToken = (token: PersonalAccessToken, trigger: HTMLElement) => void;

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

function TokenStatus({ token }: { token: PersonalAccessToken }) {
  const { label, tone } = PAT_STATUS_DISPLAY[token.status];
  return (
    <span data-token-status={token.status} className="flex flex-col items-start gap-0.5">
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <StatusDot tone={tone} />
        {label}
      </span>
      {token.status === "revoked" && token.revokedAt !== null ? (
        <WibInstantText instant={token.revokedAt} className="text-xs text-text-secondary tabular-nums" />
      ) : null}
      {token.status === "revoked" && token.revokeReason ? (
        <span className="text-xs break-words text-text-secondary [overflow-wrap:anywhere]">{token.revokeReason}</span>
      ) : null}
    </span>
  );
}

function TokenScopes({ token }: { token: PersonalAccessToken }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {token.scopes.map((scope) => (
        <li
          key={scope}
          className="rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-xs break-all text-text-secondary"
        >
          {scope}
        </li>
      ))}
    </ul>
  );
}

function TokenDate({ instant, fallback }: { instant: string | null; fallback: string }) {
  if (instant === null) return <span className="text-text-secondary">{fallback}</span>;
  return <WibInstantText instant={instant} className="text-foreground tabular-nums" />;
}

function RevokeTokenAction({
  token,
  onRevoke,
  className,
}: {
  token: PersonalAccessToken;
  onRevoke: OnRevokeToken;
  className?: string;
}) {
  if (token.status !== "active") return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-haspopup="dialog"
      aria-label={`Revoke ${token.label}`}
      className={className ?? "text-danger-text hover:text-danger-hover"}
      onClick={(event) => onRevoke(token, event.currentTarget)}
    >
      Revoke
    </Button>
  );
}

const column = createColumnHelper<PersonalAccessToken>();
const CELL = "align-top whitespace-normal";

function tokenColumns(onRevoke: OnRevokeToken) {
  return [
    column.accessor("label", {
      id: "token",
      header: "Token",
      cell: (info) => {
        const token = info.row.original;
        return (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium break-words text-foreground [overflow-wrap:anywhere]">{token.label}</span>
            <code className="font-mono text-xs break-all text-text-secondary">{token.tokenPrefix}</code>
          </div>
        );
      },
      meta: { cellClassName: CELL },
    }),
    column.accessor((row) => row.user.name, {
      id: "person",
      header: "Person",
      cell: (info) => (
        <span className="break-words text-foreground [overflow-wrap:anywhere]">{info.getValue()}</span>
      ),
      meta: { headClassName: "w-[12%]", cellClassName: CELL },
    }),
    column.accessor("scopes", {
      id: "scopes",
      header: "Scopes",
      cell: (info) => <TokenScopes token={info.row.original} />,
      meta: { headClassName: "w-[15%]", cellClassName: CELL },
    }),
    column.accessor("transportScope", {
      id: "transport",
      header: "Transport",
      cell: (info) => (
        <span className="text-foreground">{PAT_TRANSPORT_DETAILS[info.getValue()].label}</span>
      ),
      meta: { headClassName: "w-[9%]", cellClassName: CELL },
    }),
    column.display({
      id: "activity",
      header: "Expiry & last used",
      cell: (info) => {
        const row = info.row.original;
        return (
          <div className="flex flex-col gap-1.5">
            <div>
              <span className="block text-xs text-text-secondary">Expires</span>
              <TokenDate instant={row.expiresAt} fallback="—" />
            </div>
            <div>
              <span className="block text-xs text-text-secondary">Last used</span>
              <TokenDate instant={row.lastUsedAt} fallback="Never" />
            </div>
          </div>
        );
      },
      meta: { headClassName: "w-[18%]", cellClassName: CELL },
    }),
    column.accessor("status", {
      id: "status",
      header: "Status",
      cell: (info) => (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <TokenStatus token={info.row.original} />
          </div>
          <RevokeTokenAction token={info.row.original} onRevoke={onRevoke} />
        </div>
      ),
      meta: { headClassName: "w-[24%]", cellClassName: CELL },
    }),
  ];
}

export function TokenTable({
  tokens,
  onRevoke,
}: {
  tokens: readonly PersonalAccessToken[];
  /** Must be stable so row cells keep their trigger ref for focus return. */
  onRevoke: OnRevokeToken;
}) {
  const desktop = useShellTier() === "sidebar";
  const columns = useMemo(() => tokenColumns(onRevoke), [onRevoke]);

  if (desktop) {
    return (
      <DataTable
        label="Access tokens"
        columns={columns}
        data={tokens as PersonalAccessToken[]}
        getRowId={(token) => token.id}
      />
    );
  }

  return (
    <ul aria-label="Access tokens" className="divide-y divide-border rounded-lg border border-border">
      {tokens.map((token) => (
        <li key={token.id} data-token-id={token.id} className="flex flex-col gap-3 p-4 text-sm">
          <div className="flex flex-col gap-1">
            <span className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere]">
              {token.label}
            </span>
            <code className="font-mono text-xs text-text-secondary">{token.tokenPrefix}</code>
          </div>
          <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2 [&_dt]:text-text-secondary">
            <dt>Person</dt>
            <dd className="min-w-0 break-words text-foreground [overflow-wrap:anywhere]">{token.user.name}</dd>
            <dt>Status</dt>
            <dd className="min-w-0">
              <TokenStatus token={token} />
            </dd>
            <dt>Transport</dt>
            <dd className="text-foreground">{PAT_TRANSPORT_DETAILS[token.transportScope].label}</dd>
            <dt>Scopes</dt>
            <dd className="min-w-0">
              <TokenScopes token={token} />
            </dd>
            <dt>Expiry</dt>
            <dd className="min-w-0">
              <TokenDate instant={token.expiresAt} fallback="—" />
            </dd>
            <dt>Last used</dt>
            <dd className="min-w-0">
              <TokenDate instant={token.lastUsedAt} fallback="Never" />
            </dd>
          </dl>
          {token.status === "active" ? (
            <RevokeTokenAction
              token={token}
              onRevoke={onRevoke}
              className="h-11 w-full text-danger-text hover:text-danger-hover md:w-auto md:self-start"
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
