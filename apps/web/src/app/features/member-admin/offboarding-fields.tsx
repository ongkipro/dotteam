import { PROJECT_LIFECYCLE_LABELS, ROLE_LABELS } from "@dotteam/shared";
import {
  MEMBER_ADMIN_REASON_MAX_LENGTH,
  type MemberOwnedProject,
  type ProjectTransfer,
} from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { eligibleLeaders, type EligibleLeader } from "./member-admin-queries";

// Fields shared by the suspend, remove and change-role dialogs (TASK-047):
// the audited reason, the list of open projects a member owns, and one
// new-owner choice per project (TASK-051 transfers).

export const REASON_REQUIRED_MESSAGE = "Enter a reason.";
export const TRANSFER_CHOICE_REQUIRED_MESSAGE = "Choose a new owner.";

/** Client check of the audited reason, same bounds as the shared contract. */
export function reasonError(reason: string): string | null {
  const trimmed = reason.trim();
  if (trimmed.length === 0) return REASON_REQUIRED_MESSAGE;
  if (trimmed.length > MEMBER_ADMIN_REASON_MAX_LENGTH) {
    return `Use at most ${MEMBER_ADMIN_REASON_MAX_LENGTH} characters.`;
  }
  return null;
}

export interface ReasonFieldProps {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  disabled?: boolean;
  /** Visible hint of what the reason records. */
  hint: string;
}

export function ReasonField({ value, onChange, error, disabled, hint }: ReasonFieldProps) {
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id} className={error ? "text-destructive" : undefined}>
        Reason
      </Label>
      <Textarea
        id={id}
        value={value}
        disabled={disabled}
        maxLength={MEMBER_ADMIN_REASON_MAX_LENGTH}
        aria-invalid={error !== null}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-20"
      />
      <p id={hintId} className="text-sm text-text-secondary">
        {hint}
      </p>
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** `Payment Gateway Upgrade · Draft`; a flagged project says it needs an owner. */
function projectDetail(project: MemberOwnedProject): string {
  const lifecycle = PROJECT_LIFECYCLE_LABELS[project.lifecycle];
  return project.needsOwner ? `${lifecycle} · Needs owner` : lifecycle;
}

/** Plain list of the open projects a member owns (suspend confirmation). */
export function OwnedProjectList({ projects, label }: { projects: readonly MemberOwnedProject[]; label: string }) {
  return (
    <ul aria-label={label} className="divide-y divide-border rounded-lg border border-border">
      {projects.map((project) => (
        <li key={project.id} className="grid gap-0.5 px-3 py-2">
          <span className="break-words text-foreground">{project.name}</span>
          <span className="text-sm text-text-secondary">{projectDetail(project)}</span>
        </li>
      ))}
    </ul>
  );
}

function leaderDetail(leader: EligibleLeader): string {
  return leader.role === "owner"
    ? "Workspace owner"
    : `${ROLE_LABELS[leader.role]} · ${leader.sharedTeamNames.join(", ")}`;
}

/** New-owner choices of a transfer form: project id → user id. */
export type TransferChoices = Readonly<Record<string, string>>;

/**
 * The transfers to send: one per project, at the project version the dialog
 * loaded; `null` while any project has no valid choice.
 */
export function transfersOf(
  projects: readonly MemberOwnedProject[],
  choices: TransferChoices,
  candidatesOf: (project: MemberOwnedProject) => readonly EligibleLeader[],
): ProjectTransfer[] | null {
  const transfers: ProjectTransfer[] = [];
  for (const project of projects) {
    const ownerUserId = choices[project.id];
    if (ownerUserId === undefined || !candidatesOf(project).some((leader) => leader.id === ownerUserId)) {
      return null;
    }
    transfers.push({ projectId: project.id, ownerUserId, expectedVersion: project.version });
  }
  return transfers;
}

/** Eligible leaders for each project, from the whole owner directory. */
export function transferCandidates(
  members: readonly OwnerMemberDirectoryItem[],
  leavingUserId: string,
  teams: ReadonlyMap<string, string>,
): (project: MemberOwnedProject) => EligibleLeader[] {
  return (project) => eligibleLeaders(members, project, leavingUserId, teams);
}

export interface ProjectTransferFieldsProps {
  projects: readonly MemberOwnedProject[];
  candidatesOf: (project: MemberOwnedProject) => readonly EligibleLeader[];
  choices: TransferChoices;
  onChoose: (projectId: string, ownerUserId: string) => void;
  /** Show "Choose a new owner." under every project still without a valid choice. */
  showMissing: boolean;
  disabled?: boolean;
}

/** One "New owner for <project>" picker per open project the member owns. */
export function ProjectTransferFields({
  projects,
  candidatesOf,
  choices,
  onChoose,
  showMissing,
  disabled,
}: ProjectTransferFieldsProps) {
  const legendId = useId();
  return (
    <fieldset aria-labelledby={legendId} className="flex min-w-0 flex-col gap-3">
      <legend id={legendId} className="mb-1 font-medium text-foreground">
        New owners
      </legend>
      {projects.map((project) => (
        <ProjectTransferField
          key={project.id}
          project={project}
          candidates={candidatesOf(project)}
          value={choices[project.id] ?? ""}
          onChoose={(ownerUserId) => onChoose(project.id, ownerUserId)}
          showMissing={showMissing}
          disabled={disabled}
        />
      ))}
    </fieldset>
  );
}

function ProjectTransferField({
  project,
  candidates,
  value,
  onChoose,
  showMissing,
  disabled,
}: {
  project: MemberOwnedProject;
  candidates: readonly EligibleLeader[];
  value: string;
  onChoose: (ownerUserId: string) => void;
  showMissing: boolean;
  disabled?: boolean;
}) {
  const selectId = useId();
  const errorId = useId();
  const valid = candidates.some((leader) => leader.id === value);
  const missing = showMissing && !valid && candidates.length > 0;
  return (
    <div data-transfer-project={project.id} className="grid min-w-0 grid-cols-1 gap-1.5 rounded-lg border border-border p-3">
      <Label htmlFor={selectId} className="break-words">
        New owner for {project.name}
      </Label>
      <p className="text-sm text-text-secondary">{projectDetail(project)}</p>
      {candidates.length === 0 ? (
        <p role="alert" className="text-sm text-destructive">
          No member can own this project. Add a Director or CTO to one of its teams first.
        </p>
      ) : (
        <>
          <Select value={valid ? value : ""} onValueChange={onChoose} disabled={disabled}>
            <SelectTrigger
              id={selectId}
              aria-invalid={missing}
              aria-describedby={missing ? errorId : undefined}
              className="w-full min-w-0 overflow-hidden data-[size=default]:h-11 md:data-[size=default]:h-9 [&>span]:block [&>span]:min-w-0 [&>span]:truncate"
            >
              <SelectValue placeholder="Choose a new owner" />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((leader) => (
                <SelectItem key={leader.id} value={leader.id}>
                  {leader.name} · {leaderDetail(leader)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {missing ? (
            <p id={errorId} role="alert" className="text-sm text-destructive">
              {TRANSFER_CHOICE_REQUIRED_MESSAGE}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
