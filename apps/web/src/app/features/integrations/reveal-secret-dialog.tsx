import type { GithubMapping } from "@dotteam/shared/contracts/integrations";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { revealGithubMappingSecret } from "../../api/integrations";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  IntegrationAlert,
  IntegrationDialog,
  OneTimeSecretField,
  RepoFullName,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "./integration-dialog";
import { integrationCommandFailure } from "./integration-logic";
import { useIntegrationsFollowUp } from "./integration-queries";

// Audited webhook secret reveal dialog (`ui.integrations`, TASK-130, B05-L2-02).
// Calls the plain `revealGithubMappingSecret` function (no Idempotency-Key so
// every reveal writes its own audit row); keeps the secret strictly in local
// component state and wipes it immediately on close or unmount.

export function RevealSecretDialog({
  mapping,
  returnFocusRef,
  fallbackFocusRef,
  onClose,
}: {
  mapping: GithubMapping;
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const followUp = useIntegrationsFollowUp();
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [notice, setNotice] = useState<{ title: string; message: string; closed?: boolean } | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (secret !== null) copyButtonRef.current?.focus();
  }, [secret]);

  useEffect(() => {
    return () => {
      setSecret(null);
    };
  }, []);

  function handleClose() {
    if (busy.current) return;
    if (notice?.closed) {
      void followUp.refreshMappings();
    }
    setSecret(null);
    onClose();
  }

  async function confirmReveal() {
    if (busy.current || notice?.closed) return;
    setNotice(null);
    busy.current = true;
    setPending(true);
    try {
      const response = await revealGithubMappingSecret(mapping.id);
      setSecret(response.webhookSecret);
    } catch (error) {
      await followUp.recheckSession(error);
      const failure = integrationCommandFailure(error, "mapping-reveal");
      if (failure.kind === "already-revoked" || failure.kind === "refusal") {
        await followUp.refreshMappings();
        setNotice({ title: "Secret unavailable", message: failure.message, closed: true });
      } else if (failure.kind === "field") {
        setNotice({
          title: "Secret unavailable",
          message: Object.values(failure.fieldErrors)[0] ?? "The webhook secret could not be revealed.",
        });
      } else if (failure.kind === "version-conflict") {
        setNotice({
          title: "Secret unavailable",
          message: "This repository mapping changed. Close this dialog and try again.",
        });
      } else {
        if (failure.kind === "message" && failure.refresh) {
          void followUp.refreshMappings();
        }
        setNotice({ title: "Secret unavailable", message: failure.message });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (secret !== null) {
    return (
      <IntegrationDialog
        title="Webhook secret"
        description={
          <>
            Current webhook secret for{" "}
            <RepoFullName name={mapping.repoFullName} className="text-sm font-medium text-foreground" />. This reveal
            has been recorded in the audit log.
          </>
        }
        slot="reveal-secret"
        returnFocusRef={returnFocusRef}
        fallbackFocusRef={fallbackFocusRef}
        onClose={handleClose}
      >
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <OneTimeSecretField
              slot="revealed-webhook-secret"
              label="Webhook secret"
              value={secret}
              copyLabel="Copy secret"
              copyButtonRef={copyButtonRef}
              note="Cleared from this page as soon as you close this dialog."
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" className={DIALOG_BUTTON}>
                  Done
                </Button>
              </DialogClose>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      </IntegrationDialog>
    );
  }

  return (
    <IntegrationDialog
      title="Reveal secret"
      description={
        <>
          Reveal the webhook secret for{" "}
          <RepoFullName name={mapping.repoFullName} className="text-sm font-medium text-foreground" />?
        </>
      }
      slot="reveal-secret"
      busy={pending}
      returnFocusRef={returnFocusRef}
      fallbackFocusRef={fallbackFocusRef}
      onClose={handleClose}
    >
      <div className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <p className="text-sm text-text-secondary">
            Revealing the webhook secret is recorded in the audit log. Only copy it into the repository&apos;s webhook
            settings, and close this dialog right after.
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          {notice ? <IntegrationAlert title={notice.title} message={notice.message} /> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={pending}>
                {notice?.closed ? "Close" : "Cancel"}
              </Button>
            </DialogClose>
            {notice?.closed ? null : (
              <Button
                type="button"
                className={DIALOG_BUTTON}
                disabled={pending}
                onClick={() => void confirmReveal()}
              >
                {pending ? "Revealing…" : "Reveal secret"}
              </Button>
            )}
          </DialogFooter>
        </ResponsiveDialogPinned>
      </div>
    </IntegrationDialog>
  );
}
