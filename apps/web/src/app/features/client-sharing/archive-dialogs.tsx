import { addDays, epochMsToInstant } from "@dotteam/shared";
import {
  archiveProjectRequestSchema,
  FINAL_HANDOVER_DEFAULT_DAYS,
  FINAL_HANDOVER_MAX_DAYS,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useArchiveProject, useUnarchiveProject } from "../../api/client-sharing";
import { formatWibInstant } from "../../lib/format";
import { FieldError, useOverviewWrite } from "../project-overview/overview-dialog";
import { useShellMe } from "../shell/use-shell-me";
import { countLinks, parseDays, retainableLinks } from "./sharing-logic";
import {
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  SharingDialog,
  SharingDialogFooter,
  SharingWriteError,
  type SharingDialogProps,
} from "./sharing-dialog";

// Archive and unarchive of a closed project (AC-15, `B04-L2-09`). Archive
// revokes every link; an authorized leader may keep one as `Final Handover`,
// frozen on the current publication for 1-90 days. On a project that requires
// owner approval only the owner may keep one, so everyone else gets a notice
// instead of an option that could only fail.

const LEADER_MESSAGE = "Only the owner, or a Director or CTO in one of this project's teams, can archive it.";
const RETAIN_FORBIDDEN_MESSAGE =
  "This project requires owner approval, so only the workspace owner can keep a Final Handover link.";

const finalHandoverSchema = archiveProjectRequestSchema.shape.finalHandover.unwrap();

export function ArchiveDialog({
  links,
  activeCount,
  currentPubVersion,
  project,
  reload,
  refresh,
  returnFocus,
  onClose,
}: SharingDialogProps & {
  links: readonly ShareLinkView[];
  /** Links not revoked yet, expired ones included. */
  activeCount: number;
  /** `null` when nothing is published; `undefined` when that is not known (the server then decides). */
  currentPubVersion: number | null | undefined;
}) {
  const me = useShellMe();
  const archive = useArchiveProject(project.id);
  const write = useOverviewWrite("archive", project, reload);
  const [retain, setRetain] = useState(false);
  const [linkId, setLinkId] = useState("");
  const [days, setDays] = useState(String(FINAL_HANDOVER_DEFAULT_DAYS));
  const [invalid, setInvalid] = useState<{ linkId?: string; expiryDays?: string }>({});
  const linkFieldId = useId();
  const linkErrorId = useId();
  const daysId = useId();
  const daysHintId = useId();
  const daysErrorId = useId();

  const choices = retainableLinks(links);
  const ownerGated = project.requiresOwnerApproval && me.membership.role !== "owner";
  const unavailable = ownerGated
    ? RETAIN_FORBIDDEN_MESSAGE
    : currentPubVersion === null
      ? "Nothing is published, so no Final Handover link can be kept."
      : choices.length === 0
        ? "There is no active link to keep as a Final Handover link."
        : null;
  const retaining = retain && unavailable === null;
  const revoked = Math.max(activeCount - (retaining ? 1 : 0), 0);
  const parsedDays = finalHandoverSchema.shape.expiryDays.safeParse(parseDays(days) ?? Number.NaN);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (archive.isPending) return;
    const missing = retaining
      ? {
          ...(choices.some((link) => link.id === linkId) ? {} : { linkId: "Choose the link to keep." }),
          ...(parsedDays.success ? {} : { expiryDays: parsedDays.error.issues[0]?.message }),
        }
      : {};
    setInvalid(missing);
    if (Object.keys(missing).length > 0) return;
    const finalHandover = retaining && parsedDays.success ? { linkId, expiryDays: parsedDays.data } : undefined;
    const outcome = await write.run(
      ({ idempotencyKey, expectedVersion }) =>
        archive.mutateAsync({
          input: { expectedVersion, ...(finalHandover ? { finalHandover } : {}) },
          idempotencyKey,
        }),
      finalHandover ? RETAIN_FORBIDDEN_MESSAGE : LEADER_MESSAGE,
    );
    if (outcome.ok) {
      const kept = outcome.result.finalHandoverLink ? " One Final Handover link stays active." : "";
      toast.success(`Project archived. ${countLinks(outcome.result.revokedLinkCount)} revoked.${kept}`);
      onClose();
    } else {
      void refresh();
    }
  }

  return (
    <SharingDialog
      title="Archive project"
      description="An archived project leaves the project list, and its client page can no longer be edited, published or shared with new links. You can unarchive it later."
      slot="archive"
      returnFocus={returnFocus}
      onClose={onClose}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          {unavailable === null ? (
            <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-foreground md:min-h-9">
              <input
                type="checkbox"
                checked={retain}
                onChange={(event) => setRetain(event.target.checked)}
                className="size-4 shrink-0 accent-brand"
              />
              Keep one Final Handover link
            </label>
          ) : (
            <p data-slot="retain-unavailable" className="text-sm text-text-secondary">
              {unavailable}
            </p>
          )}
          {retaining ? (
            <div className="flex flex-col gap-4 rounded-md border border-border p-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={linkFieldId}>Link to keep</Label>
                <Select
                  value={linkId}
                  onValueChange={(value) => {
                    setLinkId(value);
                    setInvalid((current) => ({ ...current, linkId: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={linkFieldId}
                    aria-invalid={invalid.linkId ? true : undefined}
                    aria-describedby={invalid.linkId ? linkErrorId : undefined}
                    className="w-full min-w-0"
                  >
                    <SelectValue placeholder="Choose a link" />
                  </SelectTrigger>
                  <SelectContent className="max-w-[calc(100vw-2rem)]">
                    {choices.map((link) => (
                      <SelectItem key={link.id} value={link.id}>
                        <span className="[overflow-wrap:anywhere]">
                          {link.label} · created {formatWibInstant(link.createdAt)}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError id={linkErrorId} message={invalid.linkId} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={daysId}>Expires after (days)</Label>
                <Input
                  id={daysId}
                  inputMode="numeric"
                  autoComplete="off"
                  value={days}
                  aria-invalid={invalid.expiryDays ? true : undefined}
                  aria-describedby={invalid.expiryDays ? `${daysHintId} ${daysErrorId}` : daysHintId}
                  onChange={(event) => {
                    setDays(event.target.value);
                    setInvalid((current) => ({ ...current, expiryDays: undefined }));
                  }}
                />
                <p id={daysHintId} className="text-sm text-text-secondary">
                  1 to {FINAL_HANDOVER_MAX_DAYS} days from now
                  {parsedDays.success
                    ? `: access ends ${formatWibInstant(addDays(epochMsToInstant(Date.now()), parsedDays.data))}`
                    : ""}
                  . This replaces the link&apos;s current expiry.
                </p>
                <FieldError id={daysErrorId} message={invalid.expiryDays} />
              </div>
              <p className="text-sm text-text-secondary">
                The link keeps its address and stays frozen on
                {currentPubVersion == null ? " the current version" : ` version ${currentPubVersion}`}.
              </p>
            </div>
          ) : null}
          <p data-slot="archive-consequence" className="text-sm text-foreground">
            {revoked === 0
              ? "No link will be revoked."
              : `${countLinks(revoked)} will be revoked and will stay revoked, even if you unarchive the project.`}
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          <SharingWriteError error={write.error} reloaded={write.reloaded} />
          <SharingDialogFooter
            submit="Archive project"
            pendingLabel="Archiving…"
            pending={archive.isPending}
            destructive
          />
        </ResponsiveDialogPinned>
      </form>
    </SharingDialog>
  );
}

export function UnarchiveDialog({ project, reload, refresh, returnFocus, onClose }: SharingDialogProps) {
  const unarchive = useUnarchiveProject(project.id);
  const write = useOverviewWrite("unarchive", project, reload);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (unarchive.isPending) return;
    const outcome = await write.run(
      ({ idempotencyKey, expectedVersion }) =>
        unarchive.mutateAsync({ input: { expectedVersion }, idempotencyKey }),
      LEADER_MESSAGE,
    );
    if (outcome.ok) {
      toast.success("Project unarchived. Revoked links stay revoked.");
      onClose();
    } else {
      void refresh();
    }
  }

  return (
    <SharingDialog
      title="Unarchive project"
      description="The project returns to the project list, and its client page can be edited, published and shared again."
      slot="unarchive"
      returnFocus={returnFocus}
      onClose={onClose}
    >
      <form onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <p className="text-sm text-foreground">
            Revoked links stay revoked: create a new link for anyone who needs access. A Final Handover link stays frozen on
            its version until it expires or you revoke it.
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          <SharingWriteError error={write.error} reloaded={write.reloaded} />
          <SharingDialogFooter submit="Unarchive project" pendingLabel="Unarchiving…" pending={unarchive.isPending} />
        </ResponsiveDialogPinned>
      </form>
    </SharingDialog>
  );
}
