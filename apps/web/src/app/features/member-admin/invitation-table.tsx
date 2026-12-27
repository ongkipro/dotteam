import type { InvitationListItem } from "@dotteam/shared/contracts/members";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatRoleLabel, formatWibInstant } from "../../lib/format";
import { INVITATION_STATUS_TEXT } from "./member-admin-queries";

export interface InvitationTableProps {
  invitations: readonly InvitationListItem[];
  /** Only pending invitations offer Revoke; `trigger` takes focus back when the dialog closes. */
  onRevoke: (invitation: InvitationListItem, trigger: HTMLElement | null) => void;
}

/**
 * Invitation list (`ui.member-admin`), newest first: email, role, status and
 * expiry as text. A row never carries the token or its link (TASK-040); the
 * link exists only in the dialog that created it.
 */
export function InvitationTable({ invitations, onRevoke }: InvitationTableProps) {
  const hasPending = invitations.some((invitation) => invitation.status === "pending");
  return (
    <Table aria-label="Invitations" className="md:table-fixed">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>Email</TableHead>
          <TableHead className={cn("hidden md:table-cell", hasPending ? "md:w-[12.5%]" : "md:w-[13.5%]")}>
            Role
          </TableHead>
          <TableHead className={cn("hidden md:table-cell", hasPending ? "md:w-[13.5%]" : "md:w-[14.5%]")}>
            Status
          </TableHead>
          <TableHead className={cn("hidden md:table-cell", hasPending ? "md:w-[23.5%]" : "md:w-[25%]")}>
            Expires
          </TableHead>
          <TableHead className={hasPending ? "w-[4.75rem]" : "w-2 p-0"}>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {invitations.map((invitation) => (
          <InvitationRow key={invitation.id} invitation={invitation} hasPending={hasPending} onRevoke={onRevoke} />
        ))}
      </TableBody>
    </Table>
  );
}

function InvitationRow({
  invitation,
  hasPending,
  onRevoke,
}: {
  invitation: InvitationListItem;
  hasPending: boolean;
  onRevoke: InvitationTableProps["onRevoke"];
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const status = INVITATION_STATUS_TEXT[invitation.status];
  const expires = formatWibInstant(invitation.expiresAt);
  return (
    <TableRow data-invitation-id={invitation.id}>
      <TableCell className="whitespace-normal">
        <div className="grid gap-0.5">
          <span className="font-medium break-all text-foreground">{invitation.email}</span>
          <span className="text-text-secondary md:hidden">
            {formatRoleLabel(invitation.role)} · {status} ·{" "}
            <span className="inline-block whitespace-nowrap tabular-nums">{`Expires ${expires}`}</span>
          </span>
        </div>
      </TableCell>
      <TableCell className="hidden text-foreground md:table-cell">{formatRoleLabel(invitation.role)}</TableCell>
      <TableCell className="hidden text-foreground md:table-cell">{status}</TableCell>
      <TableCell className="hidden whitespace-normal text-text-secondary tabular-nums md:table-cell">
        {expires}
      </TableCell>
      <TableCell className={cn("text-end", !hasPending && "w-2 p-0")}>
        {invitation.status === "pending" ? (
          <Button
            ref={triggerRef}
            type="button"
            variant="outline"
            aria-label={`Revoke invitation for ${invitation.email}`}
            className="h-11 md:h-8"
            onClick={() => onRevoke(invitation, triggerRef.current)}
          >
            Revoke
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
