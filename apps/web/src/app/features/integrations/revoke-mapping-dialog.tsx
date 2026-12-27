import {
  INTEGRATION_REVOKE_REASON_MAX_LENGTH,
  revokeGithubMappingRequestSchema,
  type GithubMapping,
} from "@dotteam/shared/contracts/integrations";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRevokeGithubMapping } from "../../api/integrations";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  IntegrationAlert,
  IntegrationDialog,
  RepoFullName,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "./integration-dialog";
import { integrationCommandFailure } from "./integration-logic";
import { useIntegrationsFollowUp } from "./integration-queries";

export function RevokeMappingDialog({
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
  const revoke = useRevokeGithubMapping();
  const followUp = useIntegrationsFollowUp();
  const [target, setTarget] = useState(mapping);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [notice, setNotice] = useState<{ title: string; message: string; conflict?: boolean; closed?: boolean } | null>(
    null,
  );
  const [reloading, setReloading] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => `web-gh-map-revoke:${crypto.randomUUID()}`);
  const reasonTextareaRef = useRef<HTMLTextAreaElement>(null);
  const focusReason = useRef(false);
  const needsRefreshOnClose = useRef(false);
  const reasonId = useId();
  const reasonErrorId = useId();

  useEffect(() => {
    return () => {
      revoke.reset();
    };
  }, []);

  function handleClose() {
    if (revoke.isPending) return;
    if (notice?.closed || notice?.conflict || needsRefreshOnClose.current) {
      void followUp.refreshMappings();
    }
    onClose();
  }

  // The field is disabled while the command runs, so a server error focuses it afterwards.
  useEffect(() => {
    if (!focusReason.current || revoke.isPending || !reasonError) return;
    focusReason.current = false;
    reasonTextareaRef.current?.scrollIntoView({ block: "center" });
    reasonTextareaRef.current?.focus();
  }, [revoke.isPending, reasonError]);

  async function reloadLatest() {
    setReloading(true);
    try {
      const latest = await followUp.reloadMapping(target);
      if (latest === null) {
        setNotice({
          title: "Could not reload mapping",
          message: "The latest mapping version could not be loaded. Close this dialog to refresh the list.",
          closed: true,
        });
        return;
      }
      setTarget(latest);
      setIdempotencyKey(`web-gh-map-revoke:${crypto.randomUUID()}`);
      if (latest.status === "revoked") {
        setNotice({ title: "Already revoked", message: "This repository mapping is already revoked.", closed: true });
      } else {
        setNotice(null);
      }
    } finally {
      setReloading(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (revoke.isPending || notice?.closed || notice?.conflict) return;
    const trimmedReason = reason.trim();
    const parsed = revokeGithubMappingRequestSchema.safeParse({
      expectedVersion: target.version,
      ...(trimmedReason !== "" ? { reason: trimmedReason } : {}),
    });
    if (!parsed.success) {
      setReasonError(parsed.error.issues.find((issue) => issue.path[0] === "reason")?.message);
      reasonTextareaRef.current?.scrollIntoView({ block: "center" });
      reasonTextareaRef.current?.focus();
      return;
    }
    setReasonError(undefined);
    setNotice(null);
    try {
      await revoke.mutateAsync({ mappingId: target.id, input: parsed.data, idempotencyKey });
      toast.success("Repository mapping revoked.");
      onClose();
    } catch (error) {
      await followUp.recheckSession(error);
      const failure = integrationCommandFailure(error, "mapping-revoke");
      if (failure.kind === "field") {
        focusReason.current = failure.fieldErrors.reason !== undefined;
        setReasonError(failure.fieldErrors.reason);
      } else if (failure.kind === "version-conflict") {
        setNotice({
          title: "Mapping changed",
          message: "This repository mapping changed after you opened this dialog. Reload it before revoking.",
          conflict: true,
        });
      } else if (failure.kind === "already-revoked" || failure.kind === "refusal") {
        await followUp.refreshMappings();
        setNotice({ title: "Mapping not revoked", message: failure.message, closed: true });
      } else {
        if (failure.kind === "message" && failure.refresh) {
          needsRefreshOnClose.current = true;
        }
        setNotice({ title: "Mapping not revoked", message: failure.message });
      }
    }
  }

  return (
    <IntegrationDialog
      title="Revoke mapping"
      description={
        <>
          Revoke{" "}
          <RepoFullName name={target.repoFullName} className="text-sm font-medium text-foreground" /> for{" "}
          <strong className="font-semibold text-foreground">{target.project.name}</strong>? Later webhook deliveries are
          refused at once. Attached evidence stays in the task history.
        </>
      }
      slot="revoke-mapping"
      busy={revoke.isPending}
      returnFocusRef={returnFocusRef}
      fallbackFocusRef={fallbackFocusRef}
      onClose={handleClose}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason (optional)</Label>
            <Textarea
              ref={reasonTextareaRef}
              id={reasonId}
              value={reason}
              maxLength={INTEGRATION_REVOKE_REASON_MAX_LENGTH}
              rows={3}
              disabled={revoke.isPending || notice?.closed}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? reasonErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(undefined);
              }}
              className="text-base md:text-sm"
            />
            <FieldError id={reasonErrorId} message={reasonError} />
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          {notice ? (
            <IntegrationAlert
              title={notice.title}
              message={notice.message}
              action={
                notice.conflict ? (
                  <Button
                    type="button"
                    variant="outline"
                    className={DIALOG_BUTTON}
                    disabled={reloading}
                    onClick={() => void reloadLatest()}
                  >
                    {reloading ? "Reloading…" : "Reload mapping"}
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={revoke.isPending}>
                {notice?.closed ? "Close" : "Cancel"}
              </Button>
            </DialogClose>
            {notice?.closed ? null : (
              <Button
                type="submit"
                variant="destructive"
                className={DIALOG_BUTTON}
                disabled={revoke.isPending || notice?.conflict}
              >
                {revoke.isPending ? "Revoking…" : "Revoke mapping"}
              </Button>
            )}
          </DialogFooter>
        </ResponsiveDialogPinned>
      </form>
    </IntegrationDialog>
  );
}
