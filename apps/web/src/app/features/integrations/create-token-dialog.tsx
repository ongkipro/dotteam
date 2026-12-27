import {
  createPersonalAccessTokenRequestSchema,
  PAT_EXPIRY_DAYS_DEFAULT,
  PAT_EXPIRY_DAYS_MAX,
  PAT_EXPIRY_DAYS_MIN,
  PAT_LABEL_MAX_LENGTH,
  PAT_SCOPES,
  PAT_TRANSPORT_SCOPES,
  type PatScope,
  type PatTransportScope,
} from "@dotteam/shared/contracts/integrations";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { createPersonalAccessToken } from "../../api/integrations";
import { formatWibInstant } from "../../lib/format";
import { memberDisplayName } from "../member-admin/member-admin-queries";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  IntegrationAlert,
  IntegrationDialog,
  OneTimeSecretField,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "./integration-dialog";
import {
  integrationCommandFailure,
  listLoadErrorDescription,
  parseExpiryDays,
  PAT_SCOPE_DETAILS,
  PAT_TRANSPORT_DETAILS,
} from "./integration-logic";
import { useActiveMembersForTokens, useIntegrationsFollowUp } from "./integration-queries";

// Create personal access token dialog (`ui.integrations`, TASK-130, B05-L2-02,
// B05-L2-05). The plaintext token lives ONLY in this component's `issued`
// state — never in TanStack Query/mutation cache, storage, URL, logs or toast —
// and is wiped immediately when the dialog closes or unmounts.

interface IssuedToken {
  label: string;
  userName: string;
  expiresAt: string;
  token: string;
}

interface FieldErrors {
  userId?: string;
  label?: string;
  transportScope?: string;
  scopes?: string;
  expiresInDays?: string;
}

export function CreateTokenDialog({
  returnFocusRef,
  fallbackFocusRef,
  onClose,
}: {
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const members = useActiveMembersForTokens(true);
  const followUp = useIntegrationsFollowUp();
  const [userId, setUserId] = useState("");
  const [label, setLabel] = useState("");
  // Explicit choice: nothing is preselected (B05-L2-05).
  const [transportScope, setTransportScope] = useState<PatTransportScope | "">("");
  const [scopes, setScopes] = useState<PatScope[]>([]);
  const [expiryDays, setExpiryDays] = useState(String(PAT_EXPIRY_DAYS_DEFAULT));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<{ title: string; message: string; locked?: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [idempotencyKey] = useState(() => `web-pat-create:${crypto.randomUUID()}`);
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const memberTriggerRef = useRef<HTMLButtonElement>(null);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const firstTransportRef = useRef<HTMLInputElement>(null);
  const firstScopeRef = useRef<HTMLButtonElement>(null);
  const expiryInputRef = useRef<HTMLInputElement>(null);
  const pendingFocusErrors = useRef<FieldErrors | null>(null);
  const focusedMemberOnce = useRef(false);

  const memberId = useId();
  const memberErrorId = useId();
  const labelId = useId();
  const labelHintId = useId();
  const labelErrorId = useId();
  const transportLegendId = useId();
  const transportErrorId = useId();
  const scopesLegendId = useId();
  const scopesErrorId = useId();
  const expiryId = useId();
  const expiryHintId = useId();
  const expiryErrorId = useId();

  useEffect(() => {
    if (issued !== null) copyButtonRef.current?.focus();
  }, [issued]);

  useEffect(() => {
    if (issued !== null || members.status !== "ready" || focusedMemberOnce.current) return;
    const trigger = memberTriggerRef.current;
    if (!trigger) return;
    const dialogEl = trigger.closest('[role="dialog"]');
    const active = document.activeElement;
    const focusIsIdle = active === null || active === document.body || active === dialogEl;
    focusedMemberOnce.current = true;
    if (focusIsIdle) {
      trigger.focus();
    }
  }, [issued, members.status]);

  useEffect(() => {
    const errorsToFocus = pendingFocusErrors.current;
    if (!errorsToFocus) return;
    pendingFocusErrors.current = null;
    const target =
      (errorsToFocus.userId && memberTriggerRef.current) ||
      (errorsToFocus.label && labelInputRef.current) ||
      (errorsToFocus.transportScope && firstTransportRef.current) ||
      (errorsToFocus.scopes && firstScopeRef.current) ||
      (errorsToFocus.expiresInDays && expiryInputRef.current) ||
      null;
    if (target) {
      target.scrollIntoView({ block: "center" });
      target.focus();
    }
  }, [fieldErrors]);

  useEffect(() => {
    return () => {
      setIssued(null);
    };
  }, []);

  function toggleScope(scope: PatScope, checked: boolean) {
    setScopes((current) => (checked ? [...current, scope] : current.filter((item) => item !== scope)));
    setFieldErrors((current) => ({ ...current, scopes: undefined }));
  }

  function handleClose() {
    if (busy.current) return;
    setIssued(null);
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || notice?.locked) return;
    const parsed = createPersonalAccessTokenRequestSchema.safeParse({
      userId,
      label,
      scopes,
      transportScope: transportScope === "" ? undefined : transportScope,
      expiresInDays: parseExpiryDays(expiryDays),
    });
    if (!parsed.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "userId" && !nextErrors.userId) nextErrors.userId = issue.message;
        if (key === "label" && !nextErrors.label) nextErrors.label = issue.message;
        if (key === "transportScope" && !nextErrors.transportScope) nextErrors.transportScope = issue.message;
        if (key === "scopes" && !nextErrors.scopes) nextErrors.scopes = issue.message;
        if (key === "expiresInDays" && !nextErrors.expiresInDays) nextErrors.expiresInDays = issue.message;
      }
      pendingFocusErrors.current = nextErrors;
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setNotice(null);
    busy.current = true;
    setPending(true);
    try {
      const response = await createPersonalAccessToken(parsed.data, idempotencyKey);
      // Unblock closing as soon as the one-time token is received; the list refreshes in the background.
      busy.current = false;
      setPending(false);
      setIssued({
        label: response.personalAccessToken.label,
        userName: response.personalAccessToken.user.name,
        expiresAt: response.personalAccessToken.expiresAt,
        token: response.token,
      });
      void followUp.refreshTokens();
    } catch (error) {
      await followUp.recheckSession(error);
      const failure = integrationCommandFailure(error, "token-create");
      if (failure.kind === "field") {
        const nextErrors: FieldErrors = {
          userId: failure.fieldErrors.userId,
          label: failure.fieldErrors.label,
          transportScope: failure.fieldErrors.transportScope,
          scopes: failure.fieldErrors.scopes,
          expiresInDays: failure.fieldErrors.expiresInDays,
        };
        pendingFocusErrors.current = nextErrors;
        setFieldErrors(nextErrors);
      } else if (failure.kind === "already-created") {
        await followUp.refreshTokens();
        setNotice({ title: "Token already created", message: failure.message, locked: true });
      } else if (failure.kind === "refusal" || failure.kind === "already-revoked") {
        if (failure.kind === "refusal") {
          void followUp.refreshTokens();
        }
        setNotice({ title: "Token not created", message: failure.message });
      } else if (failure.kind === "version-conflict") {
        setNotice({ title: "Token not created", message: "The member list changed. Close and try again." });
      } else {
        if (failure.refresh) {
          void followUp.refreshTokens();
        }
        setNotice({ title: "Token not created", message: failure.message });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (issued !== null) {
    return (
      <IntegrationDialog
        title="Access token created"
        description={
          <>
            Copy this token for <strong className="font-semibold text-foreground">{issued.userName}</strong> now. You
            will not see it again.
          </>
        }
        slot="create-token"
        returnFocusRef={returnFocusRef}
        fallbackFocusRef={fallbackFocusRef}
        onClose={handleClose}
      >
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <OneTimeSecretField
              slot="one-time-token"
              label="Access token"
              value={issued.token}
              copyLabel="Copy token"
              copyButtonRef={copyButtonRef}
              note={`Shown only once: it disappears when you close this dialog. Expires ${formatWibInstant(issued.expiresAt)}.`}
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

  const membersReady = members.status === "ready";
  return (
    <IntegrationDialog
      title="Create token"
      description="Issues a personal access token for an active member. Scopes limit what the token can reach, never beyond the member's own access."
      slot="create-token"
      wide
      busy={pending}
      returnFocusRef={returnFocusRef}
      fallbackFocusRef={fallbackFocusRef}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (memberTriggerRef.current) {
          focusedMemberOnce.current = true;
          memberTriggerRef.current.focus();
        } else if (event.currentTarget instanceof HTMLElement) {
          event.currentTarget.focus();
        }
      }}
      onClose={handleClose}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={memberId}>Member</Label>
            {members.status === "loading" ? (
              <Skeleton className="h-11 w-full md:h-9" />
            ) : members.status === "error" ? (
              <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-border p-3 text-sm">
                <p className="text-foreground">Active members could not be loaded.</p>
                <p className="text-text-secondary">{listLoadErrorDescription(members.error)}</p>
                <Button
                  type="button"
                  variant="outline"
                  className={DIALOG_BUTTON}
                  disabled={members.retrying}
                  onClick={members.retry}
                >
                  {members.retrying ? "Retrying…" : "Retry"}
                </Button>
              </div>
            ) : members.status === "not-owner" ? (
              <p className="text-sm text-danger-text">Only the workspace owner can issue access tokens.</p>
            ) : (
              <Select
                value={userId}
                disabled={pending || notice?.locked}
                onValueChange={(value) => {
                  setUserId(value);
                  setFieldErrors((current) => ({ ...current, userId: undefined }));
                }}
              >
                <SelectTrigger
                  ref={memberTriggerRef}
                  id={memberId}
                  aria-invalid={fieldErrors.userId ? true : undefined}
                  aria-describedby={fieldErrors.userId ? memberErrorId : undefined}
                  className="w-full"
                >
                  <SelectValue placeholder="Choose an active member" />
                </SelectTrigger>
                <SelectContent>
                  {members.items.map((member) => (
                    <SelectItem key={member.id} value={member.id}>
                      {memberDisplayName(member)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <FieldError id={memberErrorId} message={fieldErrors.userId} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={labelId}>Label</Label>
            <Input
              ref={labelInputRef}
              id={labelId}
              value={label}
              autoComplete="off"
              placeholder="CLI on laptop"
              disabled={pending || notice?.locked}
              aria-invalid={fieldErrors.label ? true : undefined}
              aria-describedby={fieldErrors.label ? `${labelHintId} ${labelErrorId}` : labelHintId}
              onChange={(event) => {
                setLabel(event.target.value);
                setFieldErrors((current) => ({ ...current, label: undefined }));
              }}
            />
            <p id={labelHintId} className="text-sm text-text-secondary">
              At most {PAT_LABEL_MAX_LENGTH} characters.
            </p>
            <FieldError id={labelErrorId} message={fieldErrors.label} />
          </div>

          <div
            role="radiogroup"
            aria-labelledby={transportLegendId}
            aria-invalid={fieldErrors.transportScope ? true : undefined}
            aria-describedby={fieldErrors.transportScope ? transportErrorId : undefined}
            className="flex flex-col gap-2"
          >
            <p id={transportLegendId} className="text-sm font-medium text-foreground">
              Transport
            </p>
            <div className="grid gap-2">
              {PAT_TRANSPORT_SCOPES.map((option, index) => {
                const details = PAT_TRANSPORT_DETAILS[option];
                const selected = transportScope === option;
                return (
                  <label
                    key={option}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2",
                      selected ? "border-brand bg-soft-indigo" : "border-border bg-background hover:bg-surface",
                    )}
                  >
                    <input
                      ref={index === 0 ? firstTransportRef : undefined}
                      type="radio"
                      name="transportScope"
                      value={option}
                      checked={selected}
                      disabled={pending || notice?.locked}
                      onChange={() => {
                        setTransportScope(option);
                        setFieldErrors((current) => ({ ...current, transportScope: undefined }));
                      }}
                      className="mt-0.5 size-4 shrink-0 accent-brand"
                    />
                    <span className="grid gap-0.5">
                      <span className="font-medium text-foreground">{details.label}</span>
                      <span className="text-xs text-text-secondary">{details.description}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            <FieldError id={transportErrorId} message={fieldErrors.transportScope} />
          </div>

          <div
            role="group"
            aria-labelledby={scopesLegendId}
            aria-invalid={fieldErrors.scopes ? true : undefined}
            aria-describedby={fieldErrors.scopes ? scopesErrorId : undefined}
            className="flex flex-col gap-2"
          >
            <p id={scopesLegendId} className="text-sm font-medium text-foreground">
              Scopes
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {PAT_SCOPES.map((scope, index) => {
                const checkboxId = `${scopesLegendId}-${scope}`;
                const details = PAT_SCOPE_DETAILS[scope];
                return (
                  <li key={scope} className="flex min-h-11 items-start gap-3 px-3 py-2">
                    <Checkbox
                      ref={index === 0 ? firstScopeRef : undefined}
                      id={checkboxId}
                      checked={scopes.includes(scope)}
                      disabled={pending || notice?.locked}
                      className="mt-0.5 shrink-0 max-md:-mx-3.5 max-md:-mt-3 max-md:-mb-3.5"
                      onCheckedChange={(checked) => toggleScope(scope, checked === true)}
                    />
                    <label htmlFor={checkboxId} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
                      <span className="font-mono text-sm font-medium text-foreground">{details.label}</span>
                      <span className="text-xs text-text-secondary">{details.description}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <FieldError id={scopesErrorId} message={fieldErrors.scopes} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={expiryId}>Expires after (days)</Label>
            <Input
              ref={expiryInputRef}
              id={expiryId}
              inputMode="numeric"
              autoComplete="off"
              value={expiryDays}
              disabled={pending || notice?.locked}
              aria-invalid={fieldErrors.expiresInDays ? true : undefined}
              aria-describedby={fieldErrors.expiresInDays ? `${expiryHintId} ${expiryErrorId}` : expiryHintId}
              onChange={(event) => {
                setExpiryDays(event.target.value);
                setFieldErrors((current) => ({ ...current, expiresInDays: undefined }));
              }}
            />
            <p id={expiryHintId} className="text-sm text-text-secondary">
              {PAT_EXPIRY_DAYS_MIN} to {PAT_EXPIRY_DAYS_MAX} days. Default is {PAT_EXPIRY_DAYS_DEFAULT} days.
            </p>
            <FieldError id={expiryErrorId} message={fieldErrors.expiresInDays} />
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="always">
          {notice ? <IntegrationAlert title={notice.title} message={notice.message} /> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={pending}>
                {notice?.locked ? "Close" : "Cancel"}
              </Button>
            </DialogClose>
            {notice?.locked ? null : (
              <Button type="submit" className={DIALOG_BUTTON} disabled={pending || !membersReady}>
                {pending ? "Creating…" : "Create token"}
              </Button>
            )}
          </DialogFooter>
        </ResponsiveDialogPinned>
      </form>
    </IntegrationDialog>
  );
}
