import type { ActivityResourceType } from "@dotteam/shared/contracts/activity";
import { GITHUB_EVIDENCE_ATTACHED_ACTION } from "@dotteam/shared/contracts/github-evidence";

// Single action-to-sentence, action-to-resource-types, and field-label map for
// the Activity log (`ui.activity-log`, TASK-131). Kept free of React and `@/*`
// aliases so Node unit tests verify every action, resource-type combination,
// and field key against `ACTIVITY_FIELDS` in `src/lib/integrations/activity-read.ts`.

export const NO_DETAILS_RECORDED_COPY = "No details were recorded for this change.";
export const ACTIVITY_PRIVACY_NOTE =
  "Passwords, tokens, email addresses and private text are never shown here.";

/** Every resource type the server can emit for each audit action (including multi-resource composites). */
export const ACTIVITY_ACTION_RESOURCE_TYPES: Readonly<Record<string, readonly ActivityResourceType[]>> = {
  "project.created": ["project"],
  "project.lifecycle_changed": ["project", "milestone"],
  "project.teams_changed": ["project"],
  "project.baseline_created": ["project", "milestone"],
  "project.health_overridden": ["project"],
  "project.publication_cadence_changed": ["project"],
  "project.owner_reassigned": ["project"],
  "project.archived": ["project", "share_link"],
  "project.unarchived": ["project"],
  "milestone.verified": ["milestone"],
  "milestone.tasks_changed": ["milestone"],
  "period_kpi.created": ["project_period_kpi"],
  "period_kpi.updated": ["project_period_kpi"],
  "task.created": ["task"],
  "task.updated": ["task"],
  "task.assigned": ["task"],
  "task.transitioned": ["task", "milestone"],
  "task.dependency_added": ["task"],
  "task.dependency_removed": ["task"],
  "task.checklist_item_deleted": ["task"],
  "task_checklist_item.created": ["task_checklist_item"],
  "task_checklist_item.updated": ["task_checklist_item"],
  "task_evidence.added": ["task_evidence"],
  [GITHUB_EVIDENCE_ATTACHED_ACTION]: ["task_evidence"],
  "task_evidence.accepted": ["task_evidence"],
  "task_evidence.withdrawn": ["task_evidence"],
  "blocker.raised": ["blocker"],
  "blocker.updated": ["blocker"],
  "blocker.resolved": ["blocker"],
  "comment.created": ["comment"],
  "comment.assigned": ["comment_assignment"],
  "comment_assignment.acknowledged": ["comment_assignment"],
  "comment_assignment.resolved": ["comment_assignment"],
  "comment_assignment.reopened": ["comment_assignment"],
  "update.created": ["project_update"],
  "update.edited": ["project_update"],
  "update.amended": ["project_update"],
  "update.posted": ["project_update"],
  "handover.created": ["handover"],
  "handover.updated": ["handover"],
  "handover.offered": ["handover"],
  "handover.changes_requested": ["handover"],
  "handover.acknowledged": ["handover"],
  "handover.closed": ["handover"],
  "handover.canceled": ["handover"],
  "client_journey.draft_created": ["client_journey"],
  "client_journey.draft_saved": ["client_journey"],
  "client_journey.published": ["client_journey"],
  "client_journey.publication_withdrawn": ["client_journey"],
  "client_journey.asset_withdrawn": ["client_journey"],
  "client_journey.external_approval_recorded": ["client_journey"],
  "share_link.created": ["share_link"],
  "share_link.revoked": ["share_link"],
  "share_link.revoked_all": ["share_link", "project"],
  "github_repo_mapping.created": ["github_repo_mapping"],
  "github_repo_mapping.revoked": ["github_repo_mapping"],
  "github_mapping.secret_revealed": ["github_repo_mapping"],
  "team.created": ["team"],
  "team.renamed": ["team"],
  "team.member_added": ["team"],
  "team.member_removed": ["team"],
  "member.role_changed": ["member", "project"],
  "member.suspended": ["member", "project"],
  "member.reinstated": ["member", "project"],
  "member.removed": ["member", "project"],
  "identity.invitation_created": ["invitation"],
  "identity.invitation_revoked": ["invitation"],
  "identity.invitation_accepted": ["invitation"],
  "identity.recovery_issued": ["user"],
  "identity.recovery_used": ["user"],
  "identity.owner_bootstrapped": ["member"],
  "identity.owner_break_glass": ["user"],
  "personal_access_token.created": ["personal_access_token"],
  "personal_access_token.revoked": ["personal_access_token"],
  "checkin.submitted": ["daily_checkin"],
  "checkin.amended": ["daily_checkin"],
  "file.attached": ["file_object"],
  "file.revision_added": ["file_object"],
  "file.tombstoned": ["file_object"],
};

/**
 * One past-tense sentence per action. The braces hold the record as it reads
 * without a name; `activitySentence` puts the name right after that noun:
 * "archived {a project}" is "archived project Website", or "archived a project"
 * when there is no name.
 */
export const ACTIVITY_ACTION_SENTENCES: Readonly<Record<string, string>> = {
  "project.created": "created {a project}",
  "project.lifecycle_changed": "changed the status of {a project}",
  "project.teams_changed": "changed the teams of {a project}",
  "project.baseline_created": "created a baseline for {a project}",
  "project.health_overridden": "set the health of {a project} by hand",
  "project.publication_cadence_changed": "changed the publication cadence of {a project}",
  "project.owner_reassigned": "changed the accountable owner of {a project}",
  "project.archived": "archived {a project}",
  "project.unarchived": "unarchived {a project}",
  "milestone.verified": "verified {a milestone}",
  "milestone.tasks_changed": "changed the tasks of {a milestone}",
  "period_kpi.created": "created {a period KPI}",
  "period_kpi.updated": "updated {a period KPI}",
  "task.created": "created {a task}",
  "task.updated": "updated {a task}",
  "task.assigned": "changed the assignee of {a task}",
  "task.transitioned": "changed the status of {a task}",
  "task.dependency_added": "added a dependency to {a task}",
  "task.dependency_removed": "removed a dependency from {a task}",
  "task.checklist_item_deleted": "deleted a checklist item from {a task}",
  "task_checklist_item.created": "created {a checklist item}",
  "task_checklist_item.updated": "updated {a checklist item}",
  "task_evidence.added": "added {task evidence}",
  [GITHUB_EVIDENCE_ATTACHED_ACTION]: "attached {GitHub evidence}",
  "task_evidence.accepted": "accepted {task evidence}",
  "task_evidence.withdrawn": "withdrew {task evidence}",
  "blocker.raised": "raised {a blocker}",
  "blocker.updated": "updated {a blocker}",
  "blocker.resolved": "resolved {a blocker}",
  "comment.created": "posted {a comment}",
  "comment.assigned": "created {a comment assignment}",
  "comment_assignment.acknowledged": "acknowledged {a comment assignment}",
  "comment_assignment.resolved": "resolved {a comment assignment}",
  "comment_assignment.reopened": "reopened {a comment assignment}",
  "update.created": "created {a project update draft}",
  "update.edited": "edited {a project update draft}",
  "update.amended": "amended {a project update}",
  "update.posted": "posted {a project update}",
  "handover.created": "created {a handover}",
  "handover.updated": "updated {a handover}",
  "handover.offered": "offered {a handover}",
  "handover.changes_requested": "requested changes to {a handover}",
  "handover.acknowledged": "acknowledged {a handover}",
  "handover.closed": "closed {a handover}",
  "handover.canceled": "canceled {a handover}",
  "client_journey.draft_created": "created {a client journey draft}",
  "client_journey.draft_saved": "saved {a client journey draft}",
  "client_journey.published": "published {a client journey}",
  "client_journey.publication_withdrawn": "withdrew {a client journey publication}",
  "client_journey.asset_withdrawn": "withdrew {a client journey asset}",
  "client_journey.external_approval_recorded": "recorded {a client journey approval}",
  "share_link.created": "created {a share link}",
  "share_link.revoked": "revoked {a share link}",
  "share_link.revoked_all": "revoked {a share link} when revoking all links",
  "github_repo_mapping.created": "created {a GitHub mapping}",
  "github_repo_mapping.revoked": "revoked {a GitHub mapping}",
  "github_mapping.secret_revealed": "showed the webhook secret of {a GitHub mapping}",
  "team.created": "created {a team}",
  "team.renamed": "renamed {a team}",
  "team.member_added": "added a member to {a team}",
  "team.member_removed": "removed a member from {a team}",
  "member.role_changed": "changed the role of {a member}",
  "member.suspended": "suspended {a member}",
  "member.reinstated": "reinstated {a member}",
  "member.removed": "removed {a member}",
  "identity.invitation_created": "created {an invitation}",
  "identity.invitation_revoked": "revoked {an invitation}",
  "identity.invitation_accepted": "accepted {an invitation}",
  "identity.recovery_issued": "created a recovery link for {a user}",
  "identity.recovery_used": "used a recovery link for {a user}",
  "identity.owner_bootstrapped": "set up {a member} as the first owner",
  "identity.owner_break_glass": "used emergency access for {a user}",
  "personal_access_token.created": "created {an access token}",
  "personal_access_token.revoked": "revoked {an access token}",
  "checkin.submitted": "submitted {a daily check-in}",
  "checkin.amended": "amended {a daily check-in}",
  "file.attached": "attached {a file}",
  "file.revision_added": "uploaded a new revision of {a file}",
  "file.tombstoned": "removed {a file}",
};

/** Sentence overrides when a single composite action emits rows on secondary resource types. */
export const ACTIVITY_ACTION_SENTENCES_BY_RESOURCE: Readonly<
  Record<string, Partial<Readonly<Record<ActivityResourceType, string>>>>
> = {
  "project.archived": {
    share_link: "updated {a share link} when archiving the project",
  },
  "project.lifecycle_changed": {
    milestone: "confirmed {a milestone} when completing the project",
  },
  "project.baseline_created": {
    milestone: "excluded {a milestone} from a new baseline",
  },
  "task.transitioned": {
    milestone: "reopened {a milestone} after a task was reopened",
  },
  "share_link.revoked_all": {
    project: "revoked all share links of {a project}",
  },
  "member.role_changed": {
    project: "changed the accountable owner of {a project} after a role change",
  },
  "member.suspended": {
    project: "marked {a project} as needing an owner after a member was suspended",
  },
  "member.reinstated": {
    project: "kept the accountable owner of {a project} after a member was reinstated",
  },
  "member.removed": {
    project: "changed the accountable owner of {a project} after a member was removed",
  },
};

const RESOURCE_PHRASES: Readonly<Record<ActivityResourceType, string>> = {
  project: "a project",
  milestone: "a milestone",
  project_period_kpi: "a period KPI",
  task: "a task",
  task_checklist_item: "a checklist item",
  task_evidence: "task evidence",
  blocker: "a blocker",
  comment: "a comment",
  comment_assignment: "a comment assignment",
  project_update: "a project update",
  handover: "a handover",
  client_journey: "a client journey",
  share_link: "a share link",
  github_repo_mapping: "a GitHub mapping",
  member: "a member",
  team: "a team",
  invitation: "an invitation",
  user: "a user",
  personal_access_token: "an access token",
  daily_checkin: "a daily check-in",
  file_object: "a file",
  conversation: "a conversation",
  message: "a message",
};

/** Sentence template matching the row's record type; unknown actions never leak raw names. */
export function activityActionTemplate(action: string, resourceType: ActivityResourceType): string {
  const overrides = Object.hasOwn(ACTIVITY_ACTION_SENTENCES_BY_RESOURCE, action)
    ? ACTIVITY_ACTION_SENTENCES_BY_RESOURCE[action]
    : undefined;
  const template =
    overrides?.[resourceType] ??
    (Object.hasOwn(ACTIVITY_ACTION_SENTENCES, action) ? ACTIVITY_ACTION_SENTENCES[action] : undefined);
  return template ?? `made a change to {${RESOURCE_PHRASES[resourceType]}}`;
}

export const ACTIVITY_FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "Name",
  reportingMode: "Reporting mode",
  requiresOwnerApproval: "Requires approval",
  owner: "Accountable owner",
  startDate: "Start date",
  targetDate: "Target date",
  teams: "Teams",
  fromLifecycle: "Previous lifecycle",
  lifecycle: "Lifecycle",
  onHoldReviewDate: "On-hold review date",
  addedTeams: "Added teams",
  removedTeams: "Removed teams",
  milestoneCount: "Milestones",
  health: "Health",
  publicationCadenceDays: "Publication cadence (days)",
  archivedAt: "Archived at",
  status: "Status",
  finalHandover: "Final handover",
  expiresAt: "Expires at",
  addedTaskCount: "Tasks added",
  removedTaskCount: "Tasks removed",
  periodStart: "Period start",
  periodEnd: "Period end",
  targetValue: "Target value",
  actualValue: "Actual value",
  unit: "Unit",
  title: "Title",
  priority: "Priority",
  assignee: "Assignee",
  reviewer: "Reviewer",
  dueDate: "Due date",
  fromStatus: "Previous status",
  label: "Label",
  required: "Required",
  completedAt: "Completed at",
  kind: "Kind",
  repository: "Repository",
  externalId: "Reference",
  event: "Event",
  sourceActor: "GitHub user",
  state: "State",
  withdrawnAt: "Withdrawn at",
  followUpDate: "Follow-up date",
  critical: "Critical",
  sendingTeam: "Sending team",
  receivingTeam: "Receiving team",
  custodyTeam: "Custody team",
  channel: "Approval channel",
  approvedOnDate: "Approved on",
  events: "Allowed events",
  addedMembers: "Added members",
  removedMembers: "Removed members",
  role: "Role",
  person: "Member",
  transport: "Transport",
  scopes: "Scopes",
  wibDate: "Check-in date",
  contentType: "Content type",
  byteSize: "File size",
  revisionNumber: "Revision",
};

/** Readable label for a server-allowed change field; falls back to sentence case for unknown keys. */
export function activityFieldLabel(field: string): string {
  if (Object.hasOwn(ACTIVITY_FIELD_LABELS, field)) {
    return ACTIVITY_FIELD_LABELS[field]!;
  }
  const spaced = field.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return spaced.length === 0 ? field : `${spaced[0]!.toUpperCase()}${spaced.slice(1).toLowerCase()}`;
}
