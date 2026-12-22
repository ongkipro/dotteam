import {
  BLOCKER_IMPACT_MAX_LENGTH,
  BLOCKER_NEXT_ACTION_MAX_LENGTH,
  BLOCKER_RESOLUTION_REASON_MAX_LENGTH,
  CRITICAL_REQUIRES_REQUIRED_MESSAGE,
  FOLLOW_UP_DATE_PAST_MESSAGE,
  isFollowUpDateAllowed,
  type Blocker,
} from "@dotteam/shared/contracts/blockers";
import type { TaskDetail, TaskPerson } from "@dotteam/shared/contracts/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { wibToday } from "@/components/execution/logic/due-date";
import { personName } from "@/components/execution/logic/task-labels";
import { PersonPicker } from "@/components/execution/person-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  blockerQueryKeys,
  useProjectBlockers,
  useRaiseBlocker,
  useResolveBlocker,
  useUpdateBlocker,
} from "../../api/blockers";
import { ApiError } from "../../api/client";
import { useProject } from "../../api/projects";
import { taskQueryKeys } from "../../api/tasks";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { HandledCommandError, TaskCommandDialog, TOUCH_BUTTON, type CommandSession } from "./task-command-dialog";
import {
  BLOCKER_STATUS_LABELS,
  blockerOpenAge,
  blockerRights,
  NO_BLOCKER_RIGHTS,
  taskBlockerViews,
  type BlockerRights,
  type TaskBlockerView,
} from "./task-detail-model";

// UI-06 blockers panel (`ui.task-detail`, TASK-073, FR-03, `B02-L2-10`):
// between checklist and evidence. Unresolved blockers (open, mitigating)
// first as quiet bordered rows with text labels: status, Required, Critical
// (danger text, never a fill), owner, impact, next action, follow-up date
// and open age; resolved blockers collapsed below with their reason. Raise
// (owner through the kit `PersonPicker`), Mark mitigating and Resolve
// (reason) appear only when `blockerRights` allows them. Every write goes
// through `TaskCommandDialog` (one idempotency key per opening, no
// optimistic change); a refusal shows inline and refreshes the task and the
// blocker list. Task status stays the task's own value: a blocker never
// replaces it.

/** The task detail, its activity and lists (the Blocked flag) and the project blockers, after a blocker write or refusal. */
function useRefreshAfterBlockerWrite(task: TaskDetail) {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...blockerQueryKeys.lists(), task.projectId] }),
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.detail(task.id) }),
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.activity(task.id) }),
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.projectLists(task.projectId) }),
    ]);
  };
}

/** Every blocker row of the project, all pages followed. */
function useAllProjectBlockers(projectId: string) {
  // lazy: follows every page of the project list (fine for the seed's scale); upgrade = a per-task blocker read in the API.
  const blockers = useProjectBlockers(projectId);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = blockers;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  return blockers;
}

type BlockerChange = { kind: "mitigate" | "resolve"; blockerId: string };
type OpenBlockerDialog = { kind: "raise" } | BlockerChange | null;

export function TaskBlockersSection({
  task,
  userId,
  focusFallback,
}: {
  task: TaskDetail;
  userId: string;
  /** Takes focus when the control that opened a dialog is gone. */
  focusFallback: () => void;
}) {
  const project = useProject(task.projectId);
  const projectBlockers = useAllProjectBlockers(task.projectId);
  const rows = projectBlockers.data?.pages.flatMap((page) => page.items);
  const views = taskBlockerViews(task, rows);
  const active = views.filter((view) => view.status !== "resolved");
  const resolved = views.filter((view) => view.status === "resolved");
  // No actions while the project lifecycle is unknown (pending or failed).
  const rights = project.data === undefined ? NO_BLOCKER_RIGHTS : blockerRights(task, userId, project.data.lifecycle);
  const [dialog, setDialog] = useState<OpenBlockerDialog>(null);
  /** The last change dialog opened; kept mounted while it closes. */
  const [lastChange, setLastChange] = useState<BlockerChange | null>(null);
  /** Increments on each opening, so every opening is a fresh form. */
  const [dialogSession, setDialogSession] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const headingId = `${task.id}-blockers`;
  const detailsMissing = projectBlockers.isError && rows === undefined;

  function open(next: Exclude<OpenBlockerDialog, null>, trigger: HTMLElement) {
    triggerRef.current = trigger;
    setDialogSession((session) => session + 1);
    if (next.kind !== "raise") setLastChange(next);
    setDialog(next);
  }

  function returnFocus() {
    const trigger = triggerRef.current;
    if (trigger?.isConnected) trigger.focus();
    else if (headingRef.current) headingRef.current.focus();
    else focusFallback();
  }

  const closeDialog = (isOpen: boolean) => {
    if (!isOpen) setDialog(null);
  };

  const changeTarget = lastChange === null ? null : (views.find((view) => view.id === lastChange.blockerId)?.detail ?? null);

  return (
    <section aria-labelledby={headingId} data-task-section="blockers" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
          Blockers{" "}
          {views.length > 0 ? (
            <span data-blocker-counts="" className="text-sm font-normal text-text-secondary">
              {active.length} unresolved · {resolved.length} resolved
            </span>
          ) : null}
        </h2>
        {rights.raise ? (
          <Button
            type="button"
            variant="outline"
            className={TOUCH_BUTTON}
            data-blocker-action="raise"
            onClick={(event) => open({ kind: "raise" }, event.currentTarget)}
          >
            Raise blocker
          </Button>
        ) : null}
      </div>

      {views.length === 0 ? (
        <p data-blockers-empty="" className="text-sm text-text-secondary">
          No blockers.
        </p>
      ) : null}

      {detailsMissing ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-danger-text">Blocker details could not be loaded.</span>
          <Button
            type="button"
            variant="outline"
            className={TOUCH_BUTTON}
            disabled={projectBlockers.isFetching}
            onClick={() => void projectBlockers.refetch()}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {active.length > 0 ? (
        <ul data-blocker-list="unresolved" aria-label="Unresolved blockers" className="flex flex-col gap-2">
          {active.map((view) => (
            <BlockerRow key={view.id} view={view} rights={rights} detailsMissing={detailsMissing} onOpen={open} />
          ))}
        </ul>
      ) : views.length > 0 ? (
        <p className="text-sm text-text-secondary">No unresolved blockers.</p>
      ) : null}

      {resolved.length > 0 ? (
        <details data-blocker-resolved="" className="group rounded-md border border-border">
          <summary className="flex min-h-11 cursor-pointer items-center rounded-md px-3 text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9">
            Resolved blockers ({resolved.length})
          </summary>
          <ul data-blocker-list="resolved" className="flex flex-col divide-y divide-border border-t border-border">
            {resolved.map((view) => (
              <ResolvedBlockerRow key={view.id} view={view} />
            ))}
          </ul>
        </details>
      ) : null}

      {rights.raise ? (
        <RaiseBlockerDialog
          key={`raise-${dialogSession}`}
          task={task}
          open={dialog?.kind === "raise"}
          onOpenChange={closeDialog}
          returnFocus={returnFocus}
        />
      ) : null}
      {lastChange !== null && changeTarget !== null ? (
        lastChange.kind === "mitigate" ? (
          <MitigateBlockerDialog
            key={`mitigate-${dialogSession}`}
            task={task}
            blocker={changeTarget}
            rights={rights}
            open={dialog?.kind === "mitigate"}
            onOpenChange={closeDialog}
            returnFocus={returnFocus}
          />
        ) : (
          <ResolveBlockerDialog
            key={`resolve-${dialogSession}`}
            task={task}
            blocker={changeTarget}
            rights={rights}
            open={dialog?.kind === "resolve"}
            onOpenChange={closeDialog}
            returnFocus={returnFocus}
          />
        )
      ) : null}
    </section>
  );
}

function BlockerLabels({ view }: { view: TaskBlockerView }) {
  const { summary } = view;
  return (
    <span data-blocker-labels="" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium">
      <span data-blocker-status={view.status} className="text-text-secondary">
        {BLOCKER_STATUS_LABELS[view.status]}
      </span>
      {summary.critical ? (
        <span data-blocker-critical="" className="text-danger-text">
          Critical
        </span>
      ) : null}
      <span data-blocker-required={summary.required ? "required" : "optional"} className="text-foreground">
        {summary.required ? "Required" : "Optional"}
      </span>
    </span>
  );
}

function BlockerField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-medium text-text-secondary">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function BlockerRow({
  view,
  rights,
  detailsMissing,
  onOpen,
}: {
  view: TaskBlockerView;
  rights: BlockerRights;
  detailsMissing: boolean;
  onOpen: (next: BlockerChange, trigger: HTMLElement) => void;
}) {
  const { summary, detail } = view;
  const today = wibToday();
  const followUpDue = summary.followUpDate < today;
  const canMitigate = detail !== null && rights.mitigate(detail);
  const canResolve = detail !== null && rights.resolve(detail);
  return (
    <li
      data-blocker-id={view.id}
      data-blocker-row-status={view.status}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
    >
      <div className="flex flex-col gap-1">
        <BlockerLabels view={view} />
        <p data-blocker-impact="" className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          {summary.impact}
        </p>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        <BlockerField label="Owned by">
          <span data-blocker-owner="">{personName(summary.owner.name)}</span>
        </BlockerField>
        <BlockerField label="Next action">
          {detail !== null ? (
            <span data-blocker-next-action="">{detail.nextAction}</span>
          ) : (
            <span className="text-text-muted">{detailsMissing ? "Not loaded" : "Loading…"}</span>
          )}
        </BlockerField>
        <BlockerField label="Follow-up date">
          <time dateTime={summary.followUpDate} className="tabular-nums">
            {formatCalendarDate(summary.followUpDate)}
          </time>
          {followUpDue ? <span className="font-medium text-warning-text"> · Follow-up overdue</span> : null}
        </BlockerField>
        <BlockerField label="Open for">
          <span data-blocker-age="">
            {blockerOpenAge(summary.createdAt)} (since{" "}
            <time dateTime={summary.createdAt}>{formatWibInstant(summary.createdAt)}</time>)
          </span>
        </BlockerField>
        {detail !== null ? (
          <BlockerField label="Raised by">{personName(detail.raisedBy.name)}</BlockerField>
        ) : null}
      </dl>
      {canMitigate || canResolve ? (
        <div role="group" aria-label="Blocker actions" className="flex flex-wrap gap-2">
          {canMitigate ? (
            <Button
              type="button"
              variant="outline"
              className={TOUCH_BUTTON}
              data-blocker-action="mitigate"
              onClick={(event) => onOpen({ kind: "mitigate", blockerId: view.id }, event.currentTarget)}
            >
              Mark mitigating
            </Button>
          ) : null}
          {canResolve ? (
            <Button
              type="button"
              variant="outline"
              className={TOUCH_BUTTON}
              data-blocker-action="resolve"
              onClick={(event) => onOpen({ kind: "resolve", blockerId: view.id }, event.currentTarget)}
            >
              Resolve
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function ResolvedBlockerRow({ view }: { view: TaskBlockerView }) {
  const { summary, detail } = view;
  return (
    <li data-blocker-id={view.id} data-blocker-row-status="resolved" className="flex flex-col gap-1 p-3 text-sm">
      <BlockerLabels view={view} />
      <p className="text-text-secondary [overflow-wrap:anywhere]">{summary.impact}</p>
      {detail !== null && detail.resolutionReason !== null ? (
        <p data-blocker-resolution="" className="text-foreground [overflow-wrap:anywhere]">
          Reason: {detail.resolutionReason}
        </p>
      ) : null}
      <p className="text-xs text-text-secondary">
        Owner {personName(summary.owner.name)}
        {detail?.resolvedBy ? ` · Resolved by ${personName(detail.resolvedBy.name)}` : ""}
        {detail?.resolvedAt ? (
          <>
            {" · "}
            <time dateTime={detail.resolvedAt}>{formatWibInstant(detail.resolvedAt)}</time>
          </>
        ) : null}
      </p>
    </li>
  );
}

/**
 * Runs one blocker command and refreshes the task and the blocker list after
 * it, also after a refusal. With `onConflict`, a stale version (`409`) is
 * handled here: the dialog says the blocker was reloaded, and the next attempt
 * uses the reloaded version.
 */
async function runBlockerCommand(
  command: () => Promise<unknown>,
  refresh: () => Promise<void>,
  onConflict?: () => void,
): Promise<void> {
  try {
    await command();
  } catch (error) {
    await refresh();
    if (
      onConflict !== undefined &&
      error instanceof ApiError &&
      (error.code === "VERSION_CONFLICT" || error.code === "IDEMPOTENCY_CONFLICT")
    ) {
      onConflict();
      throw new HandledCommandError();
    }
    throw error;
  }
  await refresh();
}

const BLOCKER_CONFLICT_MESSAGE = "This blocker changed after you opened this dialog. It has been reloaded: check it, then confirm again.";

function FieldError({ id, message }: { id: string; message: string | null }) {
  return message === null ? null : (
    <p id={id} className="text-sm text-danger-text">
      {message}
    </p>
  );
}

function RaiseBlockerDialog({
  task,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const raise = useRaiseBlocker();
  const refresh = useRefreshAfterBlockerWrite(task);
  const today = wibToday();
  const [impact, setImpact] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [owner, setOwner] = useState<TaskPerson | null>(null);
  const [followUpDate, setFollowUpDate] = useState("");
  const [required, setRequired] = useState(true);
  const [critical, setCritical] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const ids = {
    impact: useId(),
    nextAction: useId(),
    followUpDate: useId(),
    required: useId(),
    critical: useId(),
    error: useId(),
  };

  function validate(): boolean {
    const next: Record<string, string> = {};
    if (impact.trim() === "") next.impact = "Describe the impact.";
    if (nextAction.trim() === "") next.nextAction = "Enter the next action.";
    if (followUpDate === "") next.followUpDate = "Choose a follow-up date.";
    else if (!isFollowUpDateAllowed(followUpDate, today)) next.followUpDate = FOLLOW_UP_DATE_PAST_MESSAGE;
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  return (
    <TaskCommandDialog
      name="raise-blocker"
      task={task}
      open={open}
      onOpenChange={onOpenChange}
      title="Raise blocker"
      description="A required blocker keeps the task from being accepted until it is resolved. The owner is notified."
      submitLabel="Raise blocker"
      pendingLabel="Raising…"
      returnFocus={returnFocus}
      fieldNames={["impact", "nextAction", "followUpDate", "ownerUserId"]}
      blockedReason={(current) =>
        current.status === "done" || current.status === "canceled"
          ? "This task is done or canceled, so no new blocker can be raised."
          : null
      }
      validate={validate}
      run={(session: CommandSession) =>
        runBlockerCommand(
          () =>
            raise.mutateAsync({
              taskId: session.task.id,
              idempotencyKey: session.idempotencyKey,
              input: {
                impact: impact.trim(),
                nextAction: nextAction.trim(),
                followUpDate,
                required: required || critical,
                critical,
                ...(owner === null ? {} : { ownerUserId: owner.id }),
              },
            }),
          refresh,
        ).then(() => {
          toast.success("Blocker raised.");
        })
      }
    >
      {({ failure, pending }) => {
        const fieldError = (field: string) =>
          errors[field] ?? (failure?.kind === "field" && failure.field === field ? failure.message : null);
        const impactError = fieldError("impact");
        const nextActionError = fieldError("nextAction");
        const dateError = fieldError("followUpDate");
        const ownerError = fieldError("ownerUserId");
        return (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.impact}>Impact</Label>
              <Textarea
                id={ids.impact}
                value={impact}
                maxLength={BLOCKER_IMPACT_MAX_LENGTH}
                disabled={pending}
                aria-invalid={impactError !== null || undefined}
                aria-describedby={impactError !== null ? `${ids.impact}-error` : undefined}
                onChange={(event) => setImpact(event.target.value)}
                className="min-h-20"
              />
              <FieldError id={`${ids.impact}-error`} message={impactError} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.nextAction}>Next action</Label>
              <Input
                id={ids.nextAction}
                value={nextAction}
                maxLength={BLOCKER_NEXT_ACTION_MAX_LENGTH}
                disabled={pending}
                aria-invalid={nextActionError !== null || undefined}
                aria-describedby={nextActionError !== null ? `${ids.nextAction}-error` : undefined}
                onChange={(event) => setNextAction(event.target.value)}
                className="h-11 md:h-9"
              />
              <FieldError id={`${ids.nextAction}-error`} message={nextActionError} />
            </div>
            <div className="flex flex-col gap-1.5">
              <PersonPicker
                projectId={task.projectId}
                label="Blocker owner"
                placeholder="Search project people"
                disabled={pending}
                excludeIds={owner === null ? [] : [owner.id]}
                onSelect={(person) => setOwner(person)}
              />
              <p data-blocker-owner-choice="" aria-live="polite" className="text-sm text-text-secondary">
                {owner === null ? "Owner: you (until you choose someone else)" : `Owner: ${personName(owner.name)}`}
              </p>
              {owner !== null ? (
                <Button
                  type="button"
                  variant="ghost"
                  className={cn(TOUCH_BUTTON, "self-start")}
                  disabled={pending}
                  onClick={() => setOwner(null)}
                >
                  Own it myself
                </Button>
              ) : null}
              <FieldError id={`${ids.error}-owner`} message={ownerError} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.followUpDate}>Follow-up date</Label>
              <Input
                id={ids.followUpDate}
                type="date"
                value={followUpDate}
                min={today}
                disabled={pending}
                aria-invalid={dateError !== null || undefined}
                aria-describedby={dateError !== null ? `${ids.followUpDate}-error` : undefined}
                onChange={(event) => setFollowUpDate(event.target.value)}
                className="h-11 md:h-9"
              />
              <FieldError id={`${ids.followUpDate}-error`} message={dateError} />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex min-h-11 items-center gap-3 md:min-h-9">
                <Checkbox
                  id={ids.required}
                  checked={required || critical}
                  disabled={pending || critical}
                  onCheckedChange={(next) => setRequired(next === true)}
                  className="size-5 md:size-4"
                />
                <Label htmlFor={ids.required}>Required (blocks acceptance until resolved)</Label>
              </div>
              <div className="flex min-h-11 items-center gap-3 md:min-h-9">
                <Checkbox
                  id={ids.critical}
                  checked={critical}
                  disabled={pending}
                  onCheckedChange={(next) => setCritical(next === true)}
                  className="size-5 md:size-4"
                />
                <Label htmlFor={ids.critical}>Critical</Label>
              </div>
              {critical ? <p className="text-sm text-text-secondary">{CRITICAL_REQUIRES_REQUIRED_MESSAGE}</p> : null}
            </div>
          </>
        );
      }}
    </TaskCommandDialog>
  );
}

/**
 * The blocker as this dialog loaded it (its version is `expectedVersion`).
 * It follows the live row only after a `409`, so a committed change never
 * flashes a "no longer" reason while the dialog closes.
 */
function useLoadedBlocker(blocker: Blocker, conflict: boolean): Blocker {
  const [loaded, setLoaded] = useState(blocker);
  useEffect(() => {
    if (conflict) setLoaded(blocker);
  }, [conflict, blocker]);
  return loaded;
}

function blockerNoLongerChangeable(
  blocker: Blocker,
  rights: BlockerRights,
  kind: "mitigate" | "resolve",
): string | null {
  if (blocker.status === "resolved") return "This blocker is already resolved.";
  if (kind === "mitigate" && blocker.status !== "open") return "This blocker is already mitigating.";
  const allowed = kind === "mitigate" ? rights.mitigate(blocker) : rights.resolve(blocker);
  return allowed ? null : "You can no longer change this blocker.";
}

function BlockerQuote({ blocker }: { blocker: Blocker }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm">
      <p className="font-medium text-foreground [overflow-wrap:anywhere]">{blocker.impact}</p>
      <p className="text-text-secondary [overflow-wrap:anywhere]">
        Owner {personName(blocker.owner.name)} · Next action: {blocker.nextAction}
      </p>
    </div>
  );
}

function MitigateBlockerDialog({
  task,
  blocker,
  rights,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  blocker: Blocker;
  rights: BlockerRights;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const update = useUpdateBlocker();
  const refresh = useRefreshAfterBlockerWrite(task);
  const [conflict, setConflict] = useState(false);
  const loaded = useLoadedBlocker(blocker, conflict);
  return (
    <TaskCommandDialog
      name="mitigate-blocker"
      task={task}
      open={open}
      onOpenChange={onOpenChange}
      title="Mark this blocker mitigating?"
      description="Mitigating means work around it is under way. It stays unresolved, so the task stays Blocked until it is resolved."
      submitLabel="Mark mitigating"
      pendingLabel="Saving…"
      returnFocus={returnFocus}
      blockedReason={() => blockerNoLongerChangeable(loaded, rights, "mitigate")}
      run={(session) => {
        setConflict(false);
        return runBlockerCommand(
          () =>
            update.mutateAsync({
              blockerId: loaded.id,
              idempotencyKey: session.idempotencyKey,
              input: { expectedVersion: loaded.version, status: "mitigating" },
            }),
          refresh,
          () => setConflict(true),
        ).then(() => {
          toast.success("Blocker marked mitigating.");
        });
      }}
    >
      {() => (
        <>
          <BlockerQuote blocker={loaded} />
          {conflict ? (
            <p role="alert" data-blocker-conflict="" className="text-sm text-foreground">
              {BLOCKER_CONFLICT_MESSAGE}
            </p>
          ) : null}
        </>
      )}
    </TaskCommandDialog>
  );
}

function ResolveBlockerDialog({
  task,
  blocker,
  rights,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  blocker: Blocker;
  rights: BlockerRights;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const resolve = useResolveBlocker();
  const refresh = useRefreshAfterBlockerWrite(task);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const loaded = useLoadedBlocker(blocker, conflict);
  const reasonId = useId();
  const reasonErrorId = useId();
  return (
    <TaskCommandDialog
      name="resolve-blocker"
      task={task}
      open={open}
      onOpenChange={onOpenChange}
      title="Resolve this blocker?"
      description="Resolving is final. Give the reason the team will see with the blocker and in the activity."
      submitLabel="Resolve"
      pendingLabel="Resolving…"
      returnFocus={returnFocus}
      fieldNames={["resolutionReason"]}
      blockedReason={() => blockerNoLongerChangeable(loaded, rights, "resolve")}
      validate={() => {
        if (reason.trim() === "") {
          setReasonError("Enter why the blocker is resolved.");
          return false;
        }
        setReasonError(null);
        return true;
      }}
      run={(session) => {
        setConflict(false);
        return runBlockerCommand(
          () =>
            resolve.mutateAsync({
              blockerId: loaded.id,
              idempotencyKey: session.idempotencyKey,
              input: { expectedVersion: loaded.version, resolutionReason: reason.trim() },
            }),
          refresh,
          () => setConflict(true),
        ).then(() => {
          toast.success("Blocker resolved.");
        });
      }}
    >
      {({ failure, pending }) => {
        const message =
          reasonError ?? (failure?.kind === "field" && failure.field === "resolutionReason" ? failure.message : null);
        return (
          <>
            <BlockerQuote blocker={loaded} />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={reasonId}>Resolution reason</Label>
              <Textarea
                id={reasonId}
                value={reason}
                maxLength={BLOCKER_RESOLUTION_REASON_MAX_LENGTH}
                disabled={pending}
                aria-invalid={message !== null || undefined}
                aria-describedby={message !== null ? reasonErrorId : undefined}
                onChange={(event) => {
                  setReason(event.target.value);
                  if (reasonError !== null) setReasonError(null);
                }}
                className="min-h-24"
              />
              <FieldError id={reasonErrorId} message={message} />
            </div>
            {conflict ? (
              <p role="alert" data-blocker-conflict="" className="text-sm text-foreground">
                {BLOCKER_CONFLICT_MESSAGE}
              </p>
            ) : null}
          </>
        );
      }}
    </TaskCommandDialog>
  );
}
