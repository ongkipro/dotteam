import { ROLE_LABELS } from "@dotteam/shared";
import type { InvitationListItem } from "@dotteam/shared/contracts/members";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatWibInstant } from "../../lib/format";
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
  return (
    <Table aria-label="Invitations">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>Email</TableHead>
          <TableHead className="hidden md:table-cell">Role</TableHead>
          <TableHead className="hidden md:table-cell">Status</TableHead>
          <TableHead className="hidden md:table-cell">Expires</TableHead>
          <TableHead className="w-24">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {invitations.map((invitation) => (
          <InvitationRow key={invitation.id} invitation={invitation} onRevoke={onRevoke} />
        ))}
      </TableBody>
    </Table>
  );
}

function InvitationRow({
  invitation,
  onRevoke,
}: {
  invitation: InvitationListItem;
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
            {ROLE_LABELS[invitation.role]} · {status} · Expires {expires}
          </span>
        </div>
      </TableCell>
      <TableCell className="hidden text-foreground md:table-cell">{ROLE_LABELS[invitation.role]}</TableCell>
      <TableCell className="hidden text-foreground md:table-cell">{status}</TableCell>
      <TableCell className="hidden text-text-secondary tabular-nums md:table-cell">{expires}</TableCell>
      <TableCell className="text-end">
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
