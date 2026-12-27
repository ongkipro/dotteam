import {
  createShareLinkRequestSchema,
  SHARE_LINK_EXPIRY_DAYS_MAX,
  SHARE_LINK_LABEL_MAX_LENGTH,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "../../api/client";
import { createShareLink, useRevokeShareLink } from "../../api/client-sharing";
import { formatWibInstantWithSeconds } from "../../lib/format";
import { OneTimeLink } from "../member-admin/one-time-link";
import { DIALOG_BUTTON, FieldError, overviewWriteError } from "../project-overview/overview-dialog";
import { handleSessionBoundaryError } from "../session/session-boundary";
import { useShellMe } from "../shell/use-shell-me";
import { REVOKE_LIMIT_NOTE } from "./revoke-dialogs";
import {
  attemptFor,
  createdLinkCandidates,
  createFailure,
  formatLostLinkChoice,
  parseDays,
  remainingExpiryDays,
  sharingRejectionMessage,
  type CreateAttempt,
} from "./sharing-logic";
import {
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  SharingDialog,
  SharingDialogFooter,
  type SharingDialogProps,
} from "./sharing-dialog";

// Create and Rotate (`B04-L2-08`). The full `/p/<token>` address is a secret
// shown once: it lives only in this dialog's `url` state, reaches no query or
// mutation cache (`createShareLink` is no hook), storage, URL, log or toast,
// and goes when the dialog unmounts on close or on leaving the page.
//
// Rotate is revoke, then create. Each step keeps its key until its outcome is
// known, so a retry never makes a second link. A create without a usable
// answer may have happened: the fields lock and only the same request can be
// retried. When that retry answers `share_link_already_created`, the address
// is lost for good, so the dialog offers to revoke that link and create a new
// one; the user picks the link when more than one could be it.

type Step =
  | { kind: "form" }
  /** The create may have happened: same input, same key only. */
  | { kind: "retry" }
  | { kind: "already-created"; candidates: ShareLinkView[]; certain: boolean };

/** The user's answer when the lost link may be none of the candidates. */
const REVOKE_NONE = "none";

interface Notice {
  title: string;
  message: string;
}

const LOST_ADDRESS_MESSAGE = "The link was created, but its address can no longer be shown.";

function newKey(action: "create" | "rotate-revoke"): string {
  return `web-share-link-${action}:${crypto.randomUUID()}`;
}

export function NewLinkDialog({
  rotated,
  links,
  loadLinks,
  published,
  project,
  refresh,
  returnFocus,
  onClose,
}: Omit<SharingDialogProps, "reload"> & {
  /** The link to replace; absent for a plain create. */
  rotated: ShareLinkView | null;
  links: readonly ShareLinkView[];
  /** Fresh link list, or `undefined` when it could not be loaded. */
  loadLinks: () => Promise<readonly ShareLinkView[] | undefined>;
  /** `false` when nothing is published, so a new link has nothing to show yet. */
  published: boolean;
}) {
  const queryClient = useQueryClient();
  const memberId = useShellMe().user.id;
  const revoke = useRevokeShareLink(project.id);
  const [label, setLabel] = useState(rotated?.label ?? "");
  const [days, setDays] = useState(() =>
    String(remainingExpiryDays(rotated?.expiresAt ?? null, Date.now()) ?? ""),
  );
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** `pending` before React renders it: a second submit or a close in the same tick must see it. */
  const busy = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ label?: string; expiryDays?: string }>({});
  /** The link that must be revoked before the create, with its own key. */
  const [toRevoke, setToRevoke] = useState(() => (rotated ? { link: rotated, key: newKey("rotate-revoke") } : null));
  const [revokedLabel, setRevokedLabel] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<CreateAttempt | null>(null);
  const [chosenId, setChosenId] = useState("");
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const labelErrorId = useId();
  const daysId = useId();
  const daysHintId = useId();
  const daysErrorId = useId();

  useEffect(() => {
    if (url !== null) copyButtonRef.current?.focus();
  }, [url]);

  /** Revokes the link to replace; `false` keeps the dialog where it is, with the reason shown. */
  async function revokeFirst(target: { link: ShareLinkView; key: string }): Promise<boolean> {
    try {
      await revoke.mutateAsync({
        input: { linkId: target.link.id, expectedVersion: target.link.version },
        idempotencyKey: target.key,
      });
    } catch (error) {
      const failure = overviewWriteError(error, "Only the owner, or a Director or CTO in one of this project's teams, can revoke links.");
      if (failure.kind !== "conflict") {
        const message =
          failure.kind === "refused" ? (sharingRejectionMessage(failure.reason) ?? failure.message) : failure.message;
        setNotice({ title: "No new link created", message });
        void refresh();
        return false;
      }
      const current = (await loadLinks())?.find((link) => link.id === target.link.id);
      if (current?.status !== "revoked") {
        if (current) setToRevoke({ link: current, key: newKey("rotate-revoke") });
        setNotice({
          title: "This link changed",
          message: current
            ? "It changed after you opened this dialog. The latest version was loaded: check it, then try again."
            : "The link could not be reloaded. Check your connection, then try again.",
        });
        return false;
      }
      // Revoked by someone else meanwhile: the first step is done.
    }
    setToRevoke(null);
    setRevokedLabel(target.link.label);
    return true;
  }

  async function create(next: CreateAttempt) {
    try {
      const created = await createShareLink(project.id, next.input, next.idempotencyKey);
      setUrl(new URL(created.path, window.location.origin).href);
      void refresh();
      return;
    } catch (error) {
      if (error instanceof ApiError) handleSessionBoundaryError(queryClient, error, undefined);
      const failure = createFailure(error);
      switch (failure.kind) {
        case "unknown":
          setStep({ kind: "retry" });
          setNotice({
            title: "No answer yet",
            message: "The link may have been created. Retry create: it never makes a second link.",
          });
          break;
        case "already-created": {
          const fresh = await loadLinks();
          if (fresh === undefined) {
            setStep({ kind: "retry" });
            setNotice({
              title: "Address lost",
              message: `${LOST_ADDRESS_MESSAGE} The link list could not be loaded to find it. Check your connection, then try again.`,
            });
            return;
          }
          const found = createdLinkCandidates(next, fresh, memberId);
          setStep({ kind: "already-created", candidates: found.links, certain: found.certain });
          setChosenId(found.certain ? (found.links[0]?.id ?? "") : "");
          return;
        }
        case "key-spent":
          setAttempt(null);
          setStep({ kind: "form" });
          setNotice({
            title: "No new link created",
            message: "This request can no longer be retried. Check the links on the page, then submit again.",
          });
          break;
        case "refused":
          setStep({ kind: "form" });
          setFieldErrors(failure.fields);
          if (Object.keys(failure.fields).length === 0) {
            setNotice({ title: "No new link created", message: failure.message });
          }
          break;
      }
      void refresh();
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const parsed = createShareLinkRequestSchema.safeParse({ label, expiryDays: parseDays(days) });
    if (!parsed.success) {
      const issueOf = (field: string) => parsed.error.issues.find((issue) => issue.path[0] === field)?.message;
      setFieldErrors({ label: issueOf("label"), expiryDays: issueOf("expiryDays") });
      return;
    }
    setFieldErrors({});
    setNotice(null);

    let target = toRevoke;
    if (step.kind === "already-created") {
      const lost = step.candidates.find((link) => link.id === chosenId);
      if (step.candidates.length > 0 && lost === undefined && chosenId !== REVOKE_NONE) {
        setNotice({ title: "Choose a link", message: "Choose which of these links to revoke." });
        return;
      }
      // A retry of a failed revoke keeps that link's key (and the version a `409` brought).
      if (lost === undefined) target = null;
      else if (toRevoke?.link.id !== lost.id) target = { link: lost, key: newKey("rotate-revoke") };
    }
    // After a lost address the next create is a new intent, so it takes a new key.
    const next = attemptFor(step.kind === "already-created" ? null : attempt, parsed.data, links, () => newKey("create"));
    busy.current = true;
    setPending(true);
    try {
      setToRevoke(target);
      // Until the revoke is done, the step stays: it names the link the button revokes.
      if (target !== null && !(await revokeFirst(target))) return;
      if (step.kind === "already-created") setStep({ kind: "form" });
      setAttempt(next);
      await create(next);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  /** While a request runs the dialog stays open: closing could lose the only copy of the address. */
  function close() {
    if (!busy.current) onClose();
  }

  if (url !== null) {
    return (
      <SharingDialog
        title="Client link"
        description="Copy this address now and send it to the client yourself. You will not see this link again."
        slot="new-link"
        returnFocus={returnFocus}
        onClose={close}
      >
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <OneTimeLink
              label="Link address"
              url={url}
              copyButtonRef={copyButtonRef}
              note="Anyone with this address can open the client page. It disappears when you close this dialog."
            />
            {published ? null : <NothingPublishedNote />}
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
      </SharingDialog>
    );
  }

  const lostStep = step.kind === "already-created" ? step : null;
  /** Nothing is preselected when the lost link is uncertain: until a choice is made the button revokes nothing. */
  const needsChoice = lostStep !== null && !lostStep.certain && lostStep.candidates.length > 0 && chosenId === "";
  const revokesLost = lostStep !== null && lostStep.candidates.length > 0 && chosenId !== "" && chosenId !== REVOKE_NONE;
  const locked = step.kind !== "form" || pending;
  let submitLabel = "Create link";
  if (lostStep) submitLabel = needsChoice ? "Continue" : revokesLost ? "Revoke it and create a new link" : "Create a new link";
  else if (step.kind === "retry" || revokedLabel !== null) submitLabel = "Retry create";
  else if (toRevoke !== null) submitLabel = "Revoke and create new link";

  return (
    <SharingDialog
      title={rotated ? "Rotate link" : "Create link"}
      description={
        toRevoke !== null && lostStep === null ? (
          <>
            Revokes{" "}
            <strong className="font-semibold text-foreground [overflow-wrap:anywhere]">{toRevoke.link.label}</strong>{" "}
            at once, then creates a new link. Anyone using the old address needs the new one.
          </>
        ) : (
          "Creates a private address for the client page. The client needs no account."
        )
      }
      slot={rotated ? "rotate-link" : "create-link"}
      returnFocus={returnFocus}
      onClose={close}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={labelId}>Label</Label>
            <Input
              id={labelId}
              value={label}
              maxLength={SHARE_LINK_LABEL_MAX_LENGTH}
              autoComplete="off"
              placeholder="Who is this link for?"
              readOnly={locked}
              aria-invalid={fieldErrors.label ? true : undefined}
              aria-describedby={fieldErrors.label ? labelErrorId : undefined}
              onChange={(event) => {
                setLabel(event.target.value);
                setFieldErrors((current) => ({ ...current, label: undefined }));
              }}
              className="read-only:bg-muted"
            />
            <FieldError id={labelErrorId} message={fieldErrors.label} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={daysId}>Expires after (days, optional)</Label>
            <Input
              id={daysId}
              inputMode="numeric"
              autoComplete="off"
              value={days}
              readOnly={locked}
              aria-invalid={fieldErrors.expiryDays ? true : undefined}
              aria-describedby={fieldErrors.expiryDays ? `${daysHintId} ${daysErrorId}` : daysHintId}
              onChange={(event) => {
                setDays(event.target.value);
                setFieldErrors((current) => ({ ...current, expiryDays: undefined }));
              }}
              className="read-only:bg-muted"
            />
            <p id={daysHintId} className="text-sm text-text-secondary">
              1 to {SHARE_LINK_EXPIRY_DAYS_MAX} days. Leave empty for no expiry.
            </p>
            <FieldError id={daysErrorId} message={fieldErrors.expiryDays} />
          </div>
          {rotated && revokedLabel === null ? <p className="text-sm text-text-secondary">{REVOKE_LIMIT_NOTE}</p> : null}
          {published ? null : <NothingPublishedNote />}
          {lostStep ? (
            <LostLink step={lostStep} chosenId={chosenId} onChoose={setChosenId} disabled={pending} />
          ) : null}
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          {revokedLabel !== null && !pending ? (
            <Alert data-sharing-alert="already-revoked">
              <AlertTitle>The old link is already revoked</AlertTitle>
              <AlertDescription className="text-text-secondary">
                <p className="[overflow-wrap:anywhere]">
                  {revokedLabel} no longer works, and no new address was shown yet.
                  {lostStep ? null : " Retry create to finish."}
                </p>
              </AlertDescription>
            </Alert>
          ) : null}
          {notice ? (
            <Alert variant="destructive" data-sharing-alert="create-failed">
              <AlertTitle>{notice.title}</AlertTitle>
              <AlertDescription>
                <p>{notice.message}</p>
              </AlertDescription>
            </Alert>
          ) : null}
          <SharingDialogFooter
            submit={submitLabel}
            pendingLabel="Working…"
            pending={pending}
            closeLabel={step.kind === "form" && revokedLabel === null ? "Cancel" : "Close"}
            destructive={lostStep ? revokesLost : toRevoke !== null}
            submitDisabled={needsChoice}
          />
        </ResponsiveDialogPinned>
      </form>
    </SharingDialog>
  );
}

function NothingPublishedNote() {
  return (
    <p className="text-sm text-text-secondary">
      Nothing is published yet, so the link shows an &quot;unavailable&quot; page until you publish.
    </p>
  );
}

/** The link whose address was lost: named when certain, chosen by the user when not. */
function LostLink({
  step,
  chosenId,
  onChoose,
  disabled,
}: {
  step: Extract<Step, { kind: "already-created" }>;
  chosenId: string;
  onChoose: (id: string) => void;
  disabled: boolean;
}) {
  const [only] = step.candidates;
  const choices = [
    ...step.candidates.map((link) => ({
      id: link.id,
      text: formatLostLinkChoice(link, step.candidates),
    })),
    { id: REVOKE_NONE, text: "Revoke none of them" },
  ];
  return (
    <>
      <Alert data-sharing-alert="already-created">
        <AlertTitle>Address lost</AlertTitle>
        <AlertDescription className="text-text-secondary">
          <p>{LOST_ADDRESS_MESSAGE}</p>
          {only === undefined ? (
            <p>It is not among the links that still work, so there is nothing to revoke. You can create a new one.</p>
          ) : step.certain ? (
            <p className="[overflow-wrap:anywhere]">
              It is {only.label}, created {formatWibInstantWithSeconds(only.createdAt)}. Revoke it and create a new link
              with the same settings.
            </p>
          ) : null}
        </AlertDescription>
      </Alert>
      {only === undefined || step.certain ? null : (
        <fieldset disabled={disabled} data-slot="lost-link-choice" className="flex w-full flex-col gap-1 text-sm">
          <legend className="mb-1 text-foreground">
            {step.candidates.length > 1
              ? "More than one link could be it. Choose the one to revoke:"
              : "It is this link or one that is already revoked. Choose what to revoke:"}
          </legend>
          {choices.map((choice) => (
            <label key={choice.id} className="flex min-h-11 items-center gap-3 text-foreground md:min-h-9">
              <input
                type="radio"
                name="lost-link"
                value={choice.id}
                checked={chosenId === choice.id}
                onChange={() => onChoose(choice.id)}
                className="size-4 shrink-0 accent-brand"
              />
              <span className="[overflow-wrap:anywhere]">{choice.text}</span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}
