import type { ShareLinkView } from "@dotteam/shared/contracts/client-journey";
import type { FormEvent } from "react";
import { toast } from "sonner";
import { useRevokeAllShareLinks, useRevokeShareLink } from "../../api/client-sharing";
import { useOverviewWrite } from "../project-overview/overview-dialog";
import { countLinks } from "./sharing-logic";
import {
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  SharingDialog,
  SharingDialogFooter,
  SharingWriteError,
  type SharingDialogProps,
} from "./sharing-dialog";

// Confirmed revocation of one link or of all of them (AC-CJ-05). Revoking is
// never owner-gated and stays possible while the project is archived.

const FORBIDDEN_MESSAGE = "Only the owner, or a Director or CTO in one of this project's teams, can revoke links.";

export const REVOKE_LIMIT_NOTE =
  "Revoking stops the link itself. It cannot recall files already downloaded, prints or screenshots.";

export function RevokeLinkDialog({
  link,
  project,
  reload,
  refresh,
  returnFocus,
  onClose,
}: SharingDialogProps & {
  /** The link as the list has it now, so a reload brings its newest version. */
  link: ShareLinkView;
}) {
  const revoke = useRevokeShareLink(project.id);
  const write = useOverviewWrite("link-revoke", project, reload);
  // Someone else revoked it while this dialog was open.
  const alreadyRevoked = write.reloaded && link.status === "revoked";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (revoke.isPending) return;
    const outcome = await write.run(
      ({ idempotencyKey }) =>
        revoke.mutateAsync({ input: { linkId: link.id, expectedVersion: link.version }, idempotencyKey }),
      FORBIDDEN_MESSAGE,
    );
    if (outcome.ok) {
      toast.success("Link revoked.");
      onClose();
    } else {
      void refresh();
    }
  }

  return (
    <SharingDialog
      title="Revoke link"
      description={
        <>
          Revoke <strong className="font-semibold text-foreground [overflow-wrap:anywhere]">{link.label}</strong>? Its
          address stops working at once and cannot be turned on again.
        </>
      }
      slot="link-revoke"
      returnFocus={returnFocus}
      onClose={onClose}
    >
      <form onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <p className="text-sm text-text-secondary">{REVOKE_LIMIT_NOTE}</p>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          {alreadyRevoked ? (
            <p role="status" className="text-sm text-foreground">
              This link is already revoked.
            </p>
          ) : (
            <SharingWriteError error={write.error} reloaded={write.reloaded} />
          )}
          <SharingDialogFooter
            submit={alreadyRevoked ? undefined : "Revoke link"}
            pendingLabel="Revoking…"
            pending={revoke.isPending}
            destructive
            closeLabel={alreadyRevoked ? "Close" : "Cancel"}
          />
        </ResponsiveDialogPinned>
      </form>
    </SharingDialog>
  );
}

export function RevokeAllDialog({
  activeCount,
  project,
  reload,
  refresh,
  returnFocus,
  onClose,
}: SharingDialogProps & {
  /** Links not revoked yet, expired ones included: exactly what this write revokes. */
  activeCount: number;
}) {
  const revokeAll = useRevokeAllShareLinks(project.id);
  const write = useOverviewWrite("link-revoke-all", project, reload);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (revokeAll.isPending) return;
    const outcome = await write.run(
      ({ idempotencyKey }) => revokeAll.mutateAsync({ input: {}, idempotencyKey }),
      FORBIDDEN_MESSAGE,
    );
    if (outcome.ok) {
      toast.success(`${countLinks(outcome.result.revokedCount)} revoked.`);
      onClose();
    } else {
      void refresh();
    }
  }

  return (
    <SharingDialog
      title="Revoke all links"
      description={`Revoke ${countLinks(activeCount)}? Every address of this project stops working at once and cannot be turned on again. Expired links are included.`}
      slot="link-revoke-all"
      returnFocus={returnFocus}
      onClose={onClose}
    >
      <form onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <p className="text-sm text-text-secondary">{REVOKE_LIMIT_NOTE}</p>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          <SharingWriteError error={write.error} reloaded={write.reloaded} />
          <SharingDialogFooter
            submit="Revoke all links"
            pendingLabel="Revoking…"
            pending={revokeAll.isPending}
            destructive
          />
        </ResponsiveDialogPinned>
      </form>
    </SharingDialog>
  );
}
