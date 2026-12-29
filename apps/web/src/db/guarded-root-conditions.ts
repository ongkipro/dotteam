import { CLIENT_DELIVERABLES_MAX, SHARE_LINK_ACTIVE_MAX } from "@dotteam/shared/contracts/client-journey";
import { MESSAGE_MENTIONS_MAX } from "@dotteam/shared/contracts/conversations";
import { ARCHIVABLE_PROJECT_LIFECYCLES, CLIENT_JOURNEY_LEADER_ROLES } from "../lib/permissions/project-authority";
import { activeMemberSeesProjectSql } from "../lib/permissions/project-visibility-sql";
import { HANDOVER_STATUSES, MILESTONE_STATUSES } from "./coordination-schema";
import { TASK_STATUSES } from "./execution-schema";
import {
  clientSourcesUnchangedSql,
  validateClientSourceSignature,
  type ClientSourceSignature,
} from "./guarded-client-conditions";
import {
  CONVERSATION_ACCESS_CONDITION_KINDS,
  CONVERSATION_CONDITION_KEYS,
  CONVERSATION_CONDITION_KINDS,
  CONVERSATION_CONDITION_TARGETS,
  CONVERSATION_STATE_CONDITION_KINDS,
  isConversationCondition,
  renderConversationCondition,
  validateTaskAudience,
  type ConversationRootCondition,
} from "./guarded-conversation-conditions";
import {
  MAX_CHILD_STATEMENTS,
  MAX_IDENTIFIER_LENGTH,
  isGuardedResourceTable,
  isPlainRecord,
  noUnacceptedProvenanceSql,
  publishableFileRevisionSql,
  quoteIdentifier,
  type GuardedFieldError,
  type GuardedResourceTable,
} from "./guarded-columns";
import {
  PROCESS_CONDITION_KEYS,
  PROCESS_CONDITION_KINDS,
  PROCESS_CONDITION_TARGETS,
  isProcessCondition,
  isProcessConditionKind,
  renderProcessCondition,
  validateProcessCondition,
  type ProcessRootCondition,
} from "./guarded-process-conditions";

// Allowlisted root conditions of a guarded create, single update or composite
// step (TASK-036, reopened for TASK-039 creates, TASK-040 team updates and
// TASK-051 member and project-owner composites). A caller names a condition
// kind and passes typed values; the guard renders the SQL, ANDs it into the
// root `INSERT … SELECT … WHERE` or `UPDATE … WHERE` and binds every value. A
// list of ids travels as one JSON-array parameter read through
// `json_each(?)`, so a condition adds at most three bound parameters whatever
// the list length. An update or composite-step condition about the root row
// gets that row's id from the guard, never from a caller field. A false
// condition makes the root write nothing, so the gated children, audit,
// receipt and outbox write nothing either; in a composite the sentinel
// receipt then rolls back every step.
//
// TASK-057 adds the daily-execution kinds. They are about a project or a task
// the guard resolves itself from the written row (an update: the row id; a
// create: its validated values), and on a checklist item, evidence or blocker
// row through that row's task, never from a caller field.
//
// TASK-062 adds two create-only kinds on `comment`, rendered against the
// create's own validated values: `comment_parent_open` (the commented task
// exists, or the commented update exists and is `posted`) and
// `comment_reply_target` (no reply target, or a top-level comment on the same
// task or update), because `comment.reply_to_comment_id` is FK-only.
//
// TASK-078 adds the 0006 coordination kinds (project team sharing, owner
// approval, milestones, handovers, assigned comments) and extends the project
// anchor to `project`, `milestone`, `project_period_kpi`, `handover` and
// `comment_assignment`, so the project kinds also gate those writes and
// composite steps. The visibility kinds (`actor_sees_project`,
// `actor_sees_handover`) render the single TASK-050 text from
// `src/lib/permissions/project-visibility-sql.ts`.
//
// TASK-081 anchors `eligible_project_owner_of_row` on the written row's
// project (`projectAnchor`), so project-plan writes on `milestone` and
// `project_period_kpi` re-check leader authority in SQL; on `project` the
// anchor is the row id itself, as before.
// TASK-082 adds the two remaining actor-authority kinds, so a demotion, a
// team removal or a lost assignment between the request's checks and its
// write refuses the write in SQL: `handover_sender_eligible` (a sending
// leader, or the creator while the handover is in `creatorStatuses`) and
// `comment_assignment_actor_eligible` (a leader, the assignee, or the
// assigner when `allowAssigner`). `handover_sender_eligible` ranks with the
// authority kinds, after `handover_receiver_eligible`;
// `comment_assignment_actor_eligible` ranks right before `comment_assignable`,
// so an assignment transition reports visibility (404), then authority (403),
// then assignability (422).
//
// TASK-083 adds the task-dependency kinds (`B03-L2-06`) on task updates and
// composite task steps: `task_actor_eligible` (an active leader, or, when
// `allowReviewer`, the written task's designated reviewer who is not its
// assignee) ranks with the authority kinds, right before
// `project_accepts_task_writes`; `task_predecessors_complete` (every
// predecessor `done` or `canceled`) and `task_dependency_acyclic` (the
// written successor does not reach `predecessorTaskId` through existing
// links, nor is it that task) rank after the task gates. The reopen
// coverage kinds (`task_reopen_successors_covered`,
// `task_reopen_milestones_covered`) rank last: a reopen read its successors
// and verified milestones before the write, and these refuse it when the
// write would leave one it did not read (completed or verified since).
//
// TASK-097 adds the 0007 client-journey kinds (`B04-L1-06`, `B04-L1-10`,
// `B04-L2-01`, `B04-L2-08`, `B04-L2-09`) on `client_journey`, `share_link`
// and `project` writes, all anchored on the written row's project
// (`projectAnchor`; `client_journey` and `share_link` are project-row
// tables). `client_journey_leader` ranks with the authority kinds, right
// before `project_owner_approval_satisfied`, which now renders through the
// same anchor (on `project` the anchor is the row id, as before), so a
// publish step or a retained `Final Handover` link re-checks the owner gate.
// The archive states and `publication_of_journey`, `share_link_count_below`
// and `client_assets_publishable` (422) rank after the handover states; the
// race kinds `publication_is_current`, `project_active_share_links_listed`
// and `client_sources_unchanged` (409) rank last, so a write reports 404,
// then 403, then 422, then 409.
//
// TASK-123 adds `actor_is_owner` (`B05-L1-04`): every write of a
// `personal_access_token` re-checks that the actor is the active workspace
// `owner`, ranked first so it is a 403 before the token's member is judged by
// `active_member`, which a token create now also uses. `github_repo_mapping`
// is a project-row table whose writes use `actor_sees_project` and
// `client_journey_leader` (`B05-L1-07`: owner, Director or CTO who sees the
// project). A revocation of either also uses `integration_active`, so the first
// revocation stamp is never written over.
//
// TASK-129 adds `evidence_is_candidate` (`B05-L1-07`) on `task_evidence`
// updates, whose actor is checked by `task_actor_eligible`: the first
// acceptance of GitHub evidence is never written over.
//
// TASK-188 adds the kinds of rooms, messages and tasks created from a message,
// defined and rendered in `guarded-conversation-conditions.ts`. Their access
// kinds are reported before a stored receipt; the others rank last.

/**
 * Canonical evaluation order: authority (`actor_in_teams`) before input
 * (`eligible_project_owner`, `eligible_project_owner_of_row`,
 * `active_member`, `team_has_member`), and the project-owner consequences
 * (`keeps_project_owners_in_teams`, `owns_only_listed_projects`) last. The
 * daily-execution kinds follow the same rule: project visibility first (a
 * hidden project reads as absent), then the project lifecycle and task
 * status, the named members, and the task gates last. A comment's parent
 * (`comment_parent_open`, a draft update reads as absent) follows project
 * visibility, and its reply target follows the named members. The TASK-078
 * kinds slot in the same way: visibility (`actor_sees_handover`), then the
 * assignable comment, authority (`project_owner_approval_satisfied`,
 * `handover_receiver_eligible`), states, inputs and consequences
 * (`project_owner_in_teams`, `milestone_tasks_done`) last. The orchestration
 * reports a failed visibility kind before any other failure.
 */
export const GUARDED_ROOT_CONDITION_KINDS = [
  "actor_is_owner",
  "actor_in_teams",
  "eligible_project_owner",
  "eligible_project_owner_of_row",
  "active_member",
  "team_has_member",
  "keeps_project_owners_in_teams",
  "owns_only_listed_projects",
  "actor_sees_project",
  "actor_sees_handover",
  ...CONVERSATION_ACCESS_CONDITION_KINDS,
  "comment_parent_open",
  "comment_assignment_actor_eligible",
  "comment_assignable",
  "client_journey_leader",
  "project_owner_approval_satisfied",
  "handover_receiver_eligible",
  "handover_sender_eligible",
  "task_actor_eligible",
  "project_accepts_task_writes",
  "task_in_statuses",
  "milestone_in_statuses",
  "handover_in_statuses",
  "integration_active",
  "evidence_is_candidate",
  "project_not_archived",
  "project_archived",
  "project_closed",
  "publication_of_journey",
  "share_link_count_below",
  "client_assets_publishable",
  "handover_teams_participate",
  "eligible_task_member",
  "comment_reply_target",
  "project_owner_in_teams",
  "task_has_ready_evidence",
  "task_criteria_satisfied",
  "task_no_open_required_blocker",
  "task_predecessors_complete",
  "task_dependency_acyclic",
  "milestone_tasks_done",
  "task_reopen_successors_covered",
  "task_reopen_milestones_covered",
  "publication_is_current",
  "project_active_share_links_listed",
  "client_sources_unchanged",
  ...CONVERSATION_STATE_CONDITION_KINDS,
  // TASK-136: reported by the steps of `KP-R2`, see `processConditionRank()`.
  ...PROCESS_CONDITION_KINDS,
] as const;

/**
 * Kinds whose failure means the actor cannot see the written row: reported
 * before any other failure and before a missing or stale row (AC-14).
 */
export const GUARDED_VISIBILITY_CONDITION_KINDS: readonly GuardedRootConditionKind[] = [
  "actor_sees_project",
  "actor_sees_handover",
];
export type GuardedRootConditionKind = (typeof GUARDED_ROOT_CONDITION_KINDS)[number];

type TaskStatusValue = (typeof TASK_STATUSES)[number];
type MilestoneStatusValue = (typeof MILESTONE_STATUSES)[number];
type HandoverStatusValue = (typeof HANDOVER_STATUSES)[number];

/** Roles that lead every task of a project they see: dependencies and the `Start` override (`B03-L2-06`). */
export const TASK_LEADER_ROLES = ["owner", "director", "cto"] as const;

/** Predecessor statuses that no longer hold a successor's `Start` (`B03-L2-06`). */
export const TASK_COMPLETE_PREDECESSOR_STATUSES = ["done", "canceled"] as const;

/** Roles that lead every assigned comment of a project they see (`B03-L2-10`). */
export const COMMENT_ASSIGNMENT_LEADER_ROLES = ["owner", "director", "cto"] as const;

/** Project lifecycles that accept task writes (`B02-L2-05`); `completed` and `canceled` refuse them. */
export const TASK_WRITABLE_PROJECT_LIFECYCLES = ["draft", "active", "on_hold"] as const;

/**
 * Upper bound of `eligible_task_member` conditions on one write: the
 * `B02-L2-13` mention limit, which also bounds an assignee plus a reviewer.
 */
export const MAX_ELIGIBLE_TASK_MEMBERS = 20;

/** Which guarded write a condition gates; `composite` is one step of a composite. */
export type GuardedRootConditionShape = "create" | "update" | "composite";

export type GuardedRootCondition =
  | ConversationRootCondition
  | ProcessRootCondition
  /** The acting user is an active `owner`, read at write time. */
  | { kind: "actor_is_owner" }
  /** The acting user is an active `owner`, or belongs to every listed team. */
  | { kind: "actor_in_teams"; teamIds: readonly string[] }
  /**
   * `userId` has an active `member` row and is the `owner`, or a Director/CTO
   * who belongs to at least one listed team (TASK-050 accountable-owner rule).
   */
  | { kind: "eligible_project_owner"; userId: string; teamIds: readonly string[] }
  /** The written token or mapping is still `active`, so a revoked one is never revoked again. */
  | { kind: "integration_active" }
  /** The written evidence is not withdrawn and is GitHub evidence no person accepted yet. */
  | { kind: "evidence_is_candidate" }
  /** `userId` has an active `member` row (a team member add, or the member a new token acts as). */
  | { kind: "active_member"; userId: string }
  /** `userId` belongs to the updated team (a team member removal). */
  | { kind: "team_has_member"; userId: string }
  /**
   * Removing `userId` from the updated team leaves no non-closed project whose
   * non-`owner` accountable owner is `userId` outside every participating
   * team (docs/spec/09 Batch 01 rules, TASK-040 `L2-03`).
   */
  | { kind: "keeps_project_owners_in_teams"; userId: string }
  /**
   * `userId` has an active `member` row and is the `owner`, or a Director/CTO
   * who belongs to a team participating in the written row's project
   * (TASK-050 rule against the project's own `project_team` rows; TASK-051
   * owner reassignment and removal transfers; TASK-081 project-plan leader
   * writes on the project, its milestones and its period KPIs).
   */
  | { kind: "eligible_project_owner_of_row"; userId: string }
  /**
   * The updated member's user is the accountable owner of no non-closed
   * project outside `projectIds` (TASK-051: a removal or demotion transfers,
   * and a suspension flags, every open project it owns, including one created
   * or reassigned to the member after the pre-check). May be empty.
   */
  | { kind: "owns_only_listed_projects"; projectIds: readonly string[] }
  /**
   * The acting user sees the written row's project: the TASK-050 predicate
   * (`owner`, the accountable owner, or a member of a participating team),
   * read at write time. An absent project never holds.
   */
  | { kind: "actor_sees_project" }
  /** The written row's project lifecycle is `draft`, `active` or `on_hold` (`B02-L2-05`). */
  | { kind: "project_accepts_task_writes" }
  /** The written row's task is in one of `statuses`. */
  | { kind: "task_in_statuses"; statuses: readonly TaskStatusValue[] }
  /**
   * `userId` has an active `member` row and passes the TASK-050 predicate
   * for the written row's project (an assignee, reviewer, blocker owner or
   * mention). May repeat for distinct users.
   */
  | { kind: "eligible_task_member"; userId: string }
  /**
   * The written task has ready evidence (`isReadyEvidence`): a non-withdrawn
   * http(s) URL or a non-withdrawn file revision whose `file_object` is not
   * tombstoned, neither with a GitHub provenance no person accepted yet, or at least one required checklist item with all required
   * items complete.
   */
  | { kind: "task_has_ready_evidence" }
  /** The written task has no incomplete required checklist item. */
  | { kind: "task_criteria_satisfied" }
  /** The written task has no unresolved blocker that is required or critical. */
  | { kind: "task_no_open_required_blocker" }
  /**
   * The acting user sees the written handover's project (the TASK-050
   * predicate, read at write time; a create's project from its values).
   * Ranked like `actor_sees_project`: a hidden handover reads as absent.
   */
  | { kind: "actor_sees_handover" }
  /**
   * The updated project's accountable owner is a member with role `owner`,
   * or an active member of at least one of `teamIds` (the next participating
   * teams, `B03-L2-02`).
   */
  | { kind: "project_owner_in_teams"; teamIds: readonly string[] }
  /**
   * The updated project does not require owner approval, or the acting user
   * is an active `owner` (`B03-L2-04` baseline revisions, DEC-020).
   */
  | { kind: "project_owner_approval_satisfied" }
  /**
   * Every required task linked to the updated milestone that is not
   * `canceled` is `done` and has no unresolved required or critical blocker
   * (`B03-L2-05`).
   */
  | { kind: "milestone_tasks_done" }
  /** The written milestone is in one of `statuses`. */
  | { kind: "milestone_in_statuses"; statuses: readonly MilestoneStatusValue[] }
  /** The written handover is in one of `statuses`. */
  | { kind: "handover_in_statuses"; statuses: readonly HandoverStatusValue[] }
  /**
   * The acting user leads the written handover's receiving team: an active
   * `owner`, or an active Director/CTO who belongs to that team (`B03-L2-08`).
   */
  | { kind: "handover_receiver_eligible" }
  /**
   * The acting user is an active member who leads the written handover's
   * sending team (the `owner`, or a Director/CTO who belongs to that team),
   * or created the handover while its status is one of `creatorStatuses`
   * (may be empty: leaders only) (`B03-L2-08`).
   */
  | { kind: "handover_sender_eligible"; creatorStatuses: readonly HandoverStatusValue[] }
  /**
   * The acting user is an active member who is a leader
   * (`COMMENT_ASSIGNMENT_LEADER_ROLES`), the written assignment's assignee,
   * or, when `allowAssigner`, its assigner (`B03-L2-10`).
   */
  | { kind: "comment_assignment_actor_eligible"; allowAssigner: boolean }
  /**
   * The acting user is an active member who is a leader
   * (`TASK_LEADER_ROLES`), or, when `allowReviewer`, the written task's
   * designated reviewer who is not its assignee (sign-off, `B03-L2-06`).
   * `refuseAssignee` refuses the task's assignee whatever their role
   * (acceptance of GitHub evidence, TASK-129).
   */
  | { kind: "task_actor_eligible"; allowReviewer: boolean; refuseAssignee?: true }
  /**
   * Every predecessor of the written task is `done` or `canceled`
   * (`TASK_COMPLETE_PREDECESSOR_STATUSES`).
   */
  | { kind: "task_predecessors_complete" }
  /**
   * A new link `predecessorTaskId → written task` closes no cycle: the
   * written task is not `predecessorTaskId` and does not reach it through
   * existing `task_dependency` links.
   */
  | { kind: "task_dependency_acyclic"; predecessorTaskId: string }
  /**
   * Every `done`/`in_review` task linked as a successor of the written task
   * or of a listed `successorIds` task is listed (or is the written task).
   * Exact for the transitive walk: a path through `done`/`in_review` tasks to
   * an unlisted one crosses a first link out of the listed set.
   */
  | { kind: "task_reopen_successors_covered"; successorIds: readonly string[] }
  /**
   * Every `verified` milestone that requires the written task or a listed
   * `successorIds` task (`milestone_task.required = 1`) is in `milestoneIds`.
   */
  | {
      kind: "task_reopen_milestones_covered";
      successorIds: readonly string[];
      milestoneIds: readonly string[];
    }
  /**
   * The handover's sending and receiving teams both participate in its
   * project now (a create's teams and project from its values).
   */
  | { kind: "handover_teams_participate" }
  /**
   * The acting user is an active leader (`CLIENT_JOURNEY_LEADER_ROLES`) who
   * sees the written row's project (the TASK-050 predicate), read at write
   * time (`B04-L2-01`).
   */
  | { kind: "client_journey_leader" }
  /** The written row's project is not archived (`project.archived_at IS NULL`, `B04-L2-09`). */
  | { kind: "project_not_archived" }
  /** The written row's project is archived (an unarchive). */
  | { kind: "project_archived" }
  /** The written row's project lifecycle is `completed` or `canceled` (`ARCHIVABLE_PROJECT_LIFECYCLES`). */
  | { kind: "project_closed" }
  /**
   * Every listed source of the written row's project still has the value the
   * preview read (`B04-L1-06`, `guarded-client-conditions.ts`).
   */
  | { kind: "client_sources_unchanged"; signature: ClientSourceSignature }
  /**
   * Every listed `file_revision` is publishable for the written row's
   * project (`publishableFileRevisionSql`: non-withdrawn evidence of one of
   * its tasks, live file).
   */
  | { kind: "client_assets_publishable"; fileRevisionIds: readonly string[] }
  /** `publicationId` is a publication of the written row's project that is not withdrawn. */
  | { kind: "publication_of_journey"; publicationId: string }
  /**
   * `publicationId` is the current publication of the written row's
   * project's journey and is not withdrawn (`B04-L1-10`: a retained
   * `Final Handover` pin).
   */
  | { kind: "publication_is_current"; publicationId: string }
  /**
   * The written row's project has no `active` share link outside `linkIds`
   * (`B04-L1-10`: archive and revoke-all list every link they revoke or keep).
   */
  | { kind: "project_active_share_links_listed"; linkIds: readonly string[] }
  /**
   * The written row's project has fewer than `SHARE_LINK_ACTIVE_MAX` share
   * links with `status = 'active'`, expired or not (`B04-L2-08`); the same
   * set `project_active_share_links_listed` must cover, so every revoke-all
   * stays within one composite.
   */
  | { kind: "share_link_count_below" }
  /**
   * The assigned comment is a top-level comment on a task or on a `posted`
   * project update, in a project that accepts writes (`B03-L2-10`).
   */
  | { kind: "comment_assignable" }
  /**
   * The created comment's parent is open for comments: its task exists, or
   * its project update exists and is `posted` (a draft reads as absent).
   */
  | { kind: "comment_parent_open" }
  /**
   * The created comment's `reply_to_comment_id` is NULL, or names a top-level
   * comment (itself no reply) on the same task or project update: one reply
   * level (`B02-L2-12`).
   */
  | { kind: "comment_reply_target" };

/**
 * The row a daily-execution condition is about: the updated row, or the
 * validated values of a create (whose row does not exist yet).
 */
export type GuardedConditionSubject =
  | {
      table: GuardedResourceTable;
      rowId: string;
      /** The columns the update sets, for a condition about a new value (TASK-136). */
      changes?: Readonly<Record<string, unknown>>;
    }
  | { table: GuardedResourceTable; createValues: Readonly<Record<string, unknown>> };

const TASK_ROW_TABLES = ["task_checklist_item", "task_evidence", "blocker"] as const;
const TASK_WRITE_TABLES = ["task", ...TASK_ROW_TABLES] as const;
/** Roots whose row carries its own `project_id`: the 0006 coordination, 0007 client-journey and 0008 mapping roots. */
const PROJECT_ROW_TABLES = [
  "milestone",
  "project_period_kpi",
  "handover",
  "comment_assignment",
  "client_journey",
  "share_link",
  "github_repo_mapping",
] as const;
/** Tables whose rows a project condition can be anchored on, per write shape. */
const PROJECT_CREATE_TABLES = [...TASK_WRITE_TABLES, ...PROJECT_ROW_TABLES] as const;
const PROJECT_UPDATE_TABLES = [...TASK_WRITE_TABLES, "project", ...PROJECT_ROW_TABLES] as const;

/** Per write shape, the resource tables that may carry each condition. */
const ROOT_CONDITION_TARGETS: Readonly<
  Record<GuardedRootConditionKind, Partial<Record<GuardedRootConditionShape, readonly GuardedResourceTable[]>>>
> = {
  actor_is_owner: { create: ["personal_access_token"], update: ["personal_access_token", "workspace_module"] },
  // TASK-078: on a project update, `teamIds` is the team delta (`B03-L2-02`).
  actor_in_teams: { create: ["project"], update: ["project"] },
  integration_active: { update: ["personal_access_token", "github_repo_mapping"] },
  evidence_is_candidate: { update: ["task_evidence"] },
  eligible_project_owner: { create: ["project"] },
  // TASK-081: the project-plan leader rule on the project and its plan rows.
  eligible_project_owner_of_row: {
    create: ["project_period_kpi"],
    update: ["project", "milestone", "project_period_kpi"],
    composite: ["project", "milestone"],
  },
  active_member: { create: ["personal_access_token"], update: ["team"] },
  team_has_member: { update: ["team"] },
  keeps_project_owners_in_teams: { update: ["team"] },
  owns_only_listed_projects: { composite: ["member"] },
  actor_sees_project: {
    create: [...PROJECT_CREATE_TABLES, "comment", "project_update"],
    update: [...PROJECT_UPDATE_TABLES, "project_update"],
    composite: PROJECT_UPDATE_TABLES,
  },
  project_accepts_task_writes: {
    create: PROJECT_CREATE_TABLES,
    update: PROJECT_UPDATE_TABLES,
    composite: PROJECT_UPDATE_TABLES,
  },
  task_in_statuses: { create: TASK_ROW_TABLES, update: TASK_WRITE_TABLES, composite: TASK_WRITE_TABLES },
  eligible_task_member: {
    create: ["task", "blocker", "comment", "comment_assignment"],
    update: ["task", "blocker"],
  },
  task_has_ready_evidence: { update: ["task"] },
  task_criteria_satisfied: { update: ["task"] },
  task_no_open_required_blocker: { update: ["task"] },
  comment_parent_open: { create: ["comment"] },
  comment_reply_target: { create: ["comment"] },
  actor_sees_handover: { create: ["handover"], update: ["handover"], composite: ["handover"] },
  project_owner_in_teams: { update: ["project"] },
  // TASK-097: also a publish step and a retained `Final Handover` link.
  project_owner_approval_satisfied: {
    update: ["project", "client_journey", "share_link"],
    composite: ["project", "share_link", "scope_change"],
  },
  milestone_tasks_done: { update: ["milestone"], composite: ["milestone"] },
  milestone_in_statuses: { update: ["milestone"], composite: ["milestone"] },
  handover_in_statuses: { update: ["handover"], composite: ["handover"] },
  handover_receiver_eligible: { update: ["handover"] },
  handover_sender_eligible: { update: ["handover"], composite: ["handover"] },
  comment_assignment_actor_eligible: { update: ["comment_assignment"] },
  handover_teams_participate: { create: ["handover"], update: ["handover"] },
  comment_assignable: { create: ["comment_assignment"], update: ["comment_assignment"] },
  // TASK-083: dependency writes and the `Start` override (updates), the
  // dependency create and the reopen invalidation (composite steps).
  // TASK-129: the acceptance of GitHub evidence (an evidence update).
  task_actor_eligible: { update: ["task", "task_evidence"], composite: ["task"] },
  task_predecessors_complete: { update: ["task"] },
  task_dependency_acyclic: { composite: ["task"] },
  // The reopen composite's step 0 (the reopened task).
  task_reopen_successors_covered: { composite: ["task"] },
  task_reopen_milestones_covered: { composite: ["task"] },
  // TASK-097 client-journey kinds: draft saves and publish (`client_journey`),
  // link create and revoke (`share_link`), archive, unarchive and cadence
  // (`project`), and the archive and revoke-all composites.
  client_journey_leader: {
    create: ["client_journey", "share_link", "github_repo_mapping"],
    update: ["client_journey", "share_link", "project", "github_repo_mapping"],
    composite: ["share_link", "project"],
  },
  project_not_archived: {
    create: ["client_journey", "share_link"],
    update: ["client_journey", "project"],
    composite: ["project"],
  },
  project_archived: { update: ["project"] },
  project_closed: { update: ["project"], composite: ["project"] },
  client_sources_unchanged: { update: ["client_journey"] },
  client_assets_publishable: { update: ["client_journey"] },
  publication_of_journey: { update: ["client_journey"] },
  publication_is_current: { update: ["share_link"], composite: ["share_link"] },
  project_active_share_links_listed: { update: ["project", "share_link"], composite: ["project", "share_link"] },
  share_link_count_below: { create: ["share_link"] },
  ...CONVERSATION_CONDITION_TARGETS,
  ...PROCESS_CONDITION_TARGETS,
};

const ROOT_CONDITION_KEYS: Readonly<Record<GuardedRootConditionKind, readonly string[]>> = {
  actor_is_owner: ["kind"],
  actor_in_teams: ["kind", "teamIds"],
  integration_active: ["kind"],
  evidence_is_candidate: ["kind"],
  eligible_project_owner: ["kind", "userId", "teamIds"],
  eligible_project_owner_of_row: ["kind", "userId"],
  active_member: ["kind", "userId"],
  team_has_member: ["kind", "userId"],
  keeps_project_owners_in_teams: ["kind", "userId"],
  owns_only_listed_projects: ["kind", "projectIds"],
  actor_sees_project: ["kind"],
  project_accepts_task_writes: ["kind"],
  task_in_statuses: ["kind", "statuses"],
  eligible_task_member: ["kind", "userId"],
  task_has_ready_evidence: ["kind"],
  task_criteria_satisfied: ["kind"],
  task_no_open_required_blocker: ["kind"],
  comment_parent_open: ["kind"],
  comment_reply_target: ["kind"],
  actor_sees_handover: ["kind"],
  project_owner_in_teams: ["kind", "teamIds"],
  project_owner_approval_satisfied: ["kind"],
  milestone_tasks_done: ["kind"],
  milestone_in_statuses: ["kind", "statuses"],
  handover_in_statuses: ["kind", "statuses"],
  handover_receiver_eligible: ["kind"],
  handover_sender_eligible: ["kind", "creatorStatuses"],
  comment_assignment_actor_eligible: ["kind", "allowAssigner"],
  handover_teams_participate: ["kind"],
  comment_assignable: ["kind"],
  task_actor_eligible: ["kind", "allowReviewer", "refuseAssignee"],
  task_predecessors_complete: ["kind"],
  task_dependency_acyclic: ["kind", "predecessorTaskId"],
  task_reopen_successors_covered: ["kind", "successorIds"],
  task_reopen_milestones_covered: ["kind", "successorIds", "milestoneIds"],
  client_journey_leader: ["kind"],
  project_not_archived: ["kind"],
  project_archived: ["kind"],
  project_closed: ["kind"],
  client_sources_unchanged: ["kind", "signature"],
  client_assets_publishable: ["kind", "fileRevisionIds"],
  publication_of_journey: ["kind", "publicationId"],
  publication_is_current: ["kind", "publicationId"],
  project_active_share_links_listed: ["kind", "linkIds"],
  share_link_count_below: ["kind"],
  ...CONVERSATION_CONDITION_KEYS,
  ...PROCESS_CONDITION_KEYS,
};

/** Kinds rendered against a `GuardedConditionSubject` (the written row's project or task). */
const SUBJECT_CONDITION_KINDS: readonly GuardedRootConditionKind[] = [
  "eligible_project_owner_of_row",
  "actor_sees_project",
  "project_accepts_task_writes",
  "task_in_statuses",
  "eligible_task_member",
  "task_has_ready_evidence",
  "task_criteria_satisfied",
  "task_no_open_required_blocker",
  "comment_parent_open",
  "comment_reply_target",
  "actor_sees_handover",
  "milestone_tasks_done",
  "milestone_in_statuses",
  "handover_in_statuses",
  "handover_receiver_eligible",
  "handover_teams_participate",
  "comment_assignable",
  "handover_sender_eligible",
  "comment_assignment_actor_eligible",
  "task_actor_eligible",
  "task_predecessors_complete",
  "task_dependency_acyclic",
  "task_reopen_successors_covered",
  "task_reopen_milestones_covered",
  // TASK-097: moved from the root-row kinds, so the gate follows the anchor.
  "project_owner_approval_satisfied",
  "client_journey_leader",
  "project_not_archived",
  "project_archived",
  "project_closed",
  "client_sources_unchanged",
  "client_assets_publishable",
  "publication_of_journey",
  "publication_is_current",
  "project_active_share_links_listed",
  "share_link_count_below",
  "integration_active",
  "evidence_is_candidate",
  ...CONVERSATION_CONDITION_KINDS,
  ...PROCESS_CONDITION_KINDS,
];

/** Kinds rendered against the updated root row's id. */
const ROOT_ROW_CONDITION_KINDS: readonly GuardedRootConditionKind[] = [
  "team_has_member",
  "keeps_project_owners_in_teams",
  "owns_only_listed_projects",
  "project_owner_in_teams",
];

/** Upper bound of ids in one condition list; the same budget as child statements. */
export const MAX_ROOT_CONDITION_TEAM_IDS = MAX_CHILD_STATEMENTS;

export function isGuardedRootConditionKind(value: unknown): value is GuardedRootConditionKind {
  return (GUARDED_ROOT_CONDITION_KINDS as readonly unknown[]).includes(value);
}

function isBoundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH;
}

function validateIdList(
  value: unknown,
  field: string,
  minLength: 0 | 1,
  maxLength: number = MAX_ROOT_CONDITION_TEAM_IDS,
): GuardedFieldError[] {
  const invalid = [
    {
      field,
      message: `must list ${minLength}-${maxLength} ids of at most ${MAX_IDENTIFIER_LENGTH} characters`,
    },
  ];
  if (!Array.isArray(value) || value.length < minLength || value.length > maxLength) {
    return invalid;
  }
  // An index loop, not `every`, so a hole in a sparse array (JSON `null`) is an error too.
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !isBoundedIdentifier(value[index])) {
      return invalid;
    }
  }
  if (new Set(value).size !== value.length) {
    return [{ field, message: "must not repeat an id" }];
  }
  return [];
}

/**
 * Checks `conditions` for a `shape` write on `table`: an array of known,
 * allowlisted kinds, each at most once, with exactly its own typed fields.
 * `table` `undefined` skips only the per-table and per-shape allowlist, for
 * the read-only re-check (`readGuardedMutationState`), which has no write.
 */
export function validateGuardedRootConditions(
  table: GuardedResourceTable | undefined,
  conditions: unknown,
  path = "rootConditions",
  shape: GuardedRootConditionShape = "create",
): GuardedFieldError[] {
  if (conditions === undefined) {
    return [];
  }
  if (!Array.isArray(conditions)) {
    return [{ field: path, message: "must be an array" }];
  }
  const errors: GuardedFieldError[] = [];
  const seen = new Set<string>();
  let eligibleMembers = 0;
  for (let index = 0; index < conditions.length; index += 1) {
    const condition: unknown = Object.hasOwn(conditions, index) ? conditions[index] : undefined;
    const at = `${path}[${index}]`;
    if (!isPlainRecord(condition)) {
      errors.push({ field: at, message: "must be an object" });
      continue;
    }
    const { kind } = condition;
    if (!isGuardedRootConditionKind(kind)) {
      errors.push({ field: `${at}.kind`, message: `must be one of ${GUARDED_ROOT_CONDITION_KINDS.join(", ")}` });
      continue;
    }
    if (table !== undefined && !(ROOT_CONDITION_TARGETS[kind][shape] ?? []).includes(table)) {
      errors.push({ field: `${at}.kind`, message: `is not allowed on ${table}` });
      continue;
    }
    // `eligible_task_member` may repeat, once per distinct user.
    const seenKey = kind === "eligible_task_member" ? `${kind}\u0000${String(condition.userId)}` : kind;
    if (seen.has(seenKey)) {
      errors.push({ field: `${at}.kind`, message: "repeats an earlier condition" });
    }
    seen.add(seenKey);
    if (kind === "eligible_task_member") {
      eligibleMembers += 1;
      if (eligibleMembers === MAX_ELIGIBLE_TASK_MEMBERS + 1) {
        errors.push({ field: `${at}.kind`, message: `must name at most ${MAX_ELIGIBLE_TASK_MEMBERS} members` });
      }
    }
    for (const key of Object.keys(condition)) {
      if (!ROOT_CONDITION_KEYS[kind].includes(key)) {
        errors.push({ field: `${at}.${key}`, message: "is not a field of this condition" });
      }
    }
    if (isProcessConditionKind(kind)) {
      errors.push(...validateProcessCondition(kind, condition, table, at));
      continue;
    }
    const keys = ROOT_CONDITION_KEYS[kind];
    if (keys.includes("userId") && !isBoundedIdentifier(condition.userId)) {
      errors.push({
        field: `${at}.userId`,
        message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      });
    }
    if (keys.includes("teamIds")) {
      errors.push(...validateIdList(condition.teamIds, `${at}.teamIds`, 1));
    }
    if (keys.includes("projectIds")) {
      errors.push(...validateIdList(condition.projectIds, `${at}.projectIds`, 0));
    }
    if (keys.includes("statuses")) {
      errors.push(...validateStatuses(condition.statuses, `${at}.statuses`, STATUSES_BY_KIND[kind] ?? TASK_STATUSES));
    }
    if (keys.includes("creatorStatuses")) {
      errors.push(...validateCreatorStatuses(condition.creatorStatuses, `${at}.creatorStatuses`));
    }
    if (keys.includes("allowAssigner") && typeof condition.allowAssigner !== "boolean") {
      errors.push({ field: `${at}.allowAssigner`, message: "must be a boolean" });
    }
    if (keys.includes("allowReviewer") && typeof condition.allowReviewer !== "boolean") {
      errors.push({ field: `${at}.allowReviewer`, message: "must be a boolean" });
    }
    if (keys.includes("refuseAssignee") && condition.refuseAssignee !== undefined && condition.refuseAssignee !== true) {
      errors.push({ field: `${at}.refuseAssignee`, message: "must be true when present" });
    }
    if (keys.includes("predecessorTaskId") && !isBoundedIdentifier(condition.predecessorTaskId)) {
      errors.push({
        field: `${at}.predecessorTaskId`,
        message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      });
    }
    if (keys.includes("successorIds")) {
      errors.push(...validateIdList(condition.successorIds, `${at}.successorIds`, 0));
    }
    if (keys.includes("milestoneIds")) {
      errors.push(...validateIdList(condition.milestoneIds, `${at}.milestoneIds`, 0));
    }
    if (keys.includes("signature")) {
      errors.push(...validateClientSourceSignature(condition.signature, `${at}.signature`));
    }
    if (keys.includes("fileRevisionIds")) {
      errors.push(...validateIdList(condition.fileRevisionIds, `${at}.fileRevisionIds`, 1, CLIENT_DELIVERABLES_MAX));
    }
    if (keys.includes("publicationId") && !isBoundedIdentifier(condition.publicationId)) {
      errors.push({
        field: `${at}.publicationId`,
        message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      });
    }
    if (keys.includes("userIds")) {
      errors.push(...validateIdList(condition.userIds, `${at}.userIds`, 1, MESSAGE_MENTIONS_MAX));
    }
    if (keys.includes("messageId") && !isBoundedIdentifier(condition.messageId)) {
      errors.push({
        field: `${at}.messageId`,
        message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      });
    }
    if (keys.includes("snapshot")) {
      errors.push(...validateTaskAudience(condition.snapshot, `${at}.snapshot`));
    }
    if (keys.includes("linkIds")) {
      errors.push(...validateIdList(condition.linkIds, `${at}.linkIds`, 0, SHARE_LINK_ACTIVE_MAX));
    }
  }
  return errors;
}

/** The status enum of each `*_in_statuses` kind. */
const STATUSES_BY_KIND: Partial<Record<GuardedRootConditionKind, readonly string[]>> = {
  task_in_statuses: TASK_STATUSES,
  milestone_in_statuses: MILESTONE_STATUSES,
  handover_in_statuses: HANDOVER_STATUSES,
};

function validateStatuses(value: unknown, field: string, allowed: readonly string[]): GuardedFieldError[] {
  const invalid = [{ field, message: `must list 1-${allowed.length} distinct of ${allowed.join(", ")}` }];
  if (!Array.isArray(value) || value.length < 1 || value.length > allowed.length) {
    return invalid;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !(allowed as readonly unknown[]).includes(value[index])) {
      return invalid;
    }
  }
  return new Set(value).size === value.length ? [] : invalid;
}

/** `handover_sender_eligible.creatorStatuses`: distinct handover statuses, possibly none. */
function validateCreatorStatuses(value: unknown, field: string): GuardedFieldError[] {
  if (Array.isArray(value) && value.length === 0) {
    return [];
  }
  return validateStatuses(value, field, HANDOVER_STATUSES);
}

/**
 * Checks the `rootConditions` of one composite step. A table with no
 * composite-step kind refuses any condition list as a whole; otherwise each
 * condition must be allowlisted for a composite step on `table`. Used by both
 * the orchestration and `buildGuardedCompositeBatch`, so a condition is
 * validated and rendered, never silently dropped.
 */
export function validateCompositeStepRootConditions(
  table: unknown,
  conditions: unknown,
  path: string,
): GuardedFieldError[] {
  if (conditions === undefined) {
    return [];
  }
  const acceptsConditions =
    isGuardedResourceTable(table) &&
    Object.values(ROOT_CONDITION_TARGETS).some((target) => (target.composite ?? []).includes(table));
  if (!acceptsConditions) {
    return [{ field: path, message: "is not allowed on a composite step" }];
  }
  return validateGuardedRootConditions(table, conditions, path, "composite");
}

/** Conditions in `GUARDED_ROOT_CONDITION_KINDS` order, so the first failure is deterministic. */
export function orderGuardedRootConditions(
  conditions: readonly GuardedRootCondition[] | undefined,
): GuardedRootCondition[] {
  return [...(conditions ?? [])].sort(
    (left, right) =>
      GUARDED_ROOT_CONDITION_KINDS.indexOf(left.kind) - GUARDED_ROOT_CONDITION_KINDS.indexOf(right.kind),
  );
}

export interface RenderedRootCondition {
  /** Parenthesized boolean SQL expression; identifiers come only from this file. */
  sql: string;
  params: (string | null)[];
}

/** A scalar SQL expression (a project or task id) with its bound parameters. */
interface RenderedAnchor {
  sql: string;
  params: (string | null)[];
}

function createValue(values: Readonly<Record<string, unknown>>, column: string): string | null {
  const value = values[column];
  return typeof value === "string" ? value : null;
}

function isTaskRowTable(table: GuardedResourceTable): table is (typeof TASK_ROW_TABLES)[number] {
  return (TASK_ROW_TABLES as readonly string[]).includes(table);
}

function isProjectRowTable(table: GuardedResourceTable): table is (typeof PROJECT_ROW_TABLES)[number] {
  return (PROJECT_ROW_TABLES as readonly string[]).includes(table);
}

/** The task id of a stored checklist item, evidence or blocker row. */
function taskOfStoredRow(table: (typeof TASK_ROW_TABLES)[number], rowId: string): RenderedAnchor {
  return {
    sql: `(SELECT "anchor_row"."task_id" FROM ${quoteIdentifier(table)} AS "anchor_row" WHERE "anchor_row"."id" = ?)`,
    params: [rowId],
  };
}

function projectOfTask(task: RenderedAnchor): RenderedAnchor {
  return {
    sql: `(SELECT "anchor_task"."project_id" FROM "task" AS "anchor_task" WHERE "anchor_task"."id" = ${task.sql})`,
    params: task.params,
  };
}

/** The project the written row belongs to, resolved by the guard. */
function projectAnchor(subject: GuardedConditionSubject | undefined): RenderedAnchor {
  if (subject === undefined) {
    throw new TypeError("a project condition needs the written row");
  }
  const { table } = subject;
  if ("rowId" in subject) {
    if (table === "task") {
      return projectOfTask({ sql: "?", params: [subject.rowId] });
    }
    if (isTaskRowTable(table)) {
      return projectOfTask(taskOfStoredRow(table, subject.rowId));
    }
    if (table === "project_update") {
      return {
        sql: `(SELECT "anchor_update"."project_id" FROM "project_update" AS "anchor_update" WHERE "anchor_update"."id" = ?)`,
        params: [subject.rowId],
      };
    }
    if (table === "project") {
      return { sql: "?", params: [subject.rowId] };
    }
    if (isProjectRowTable(table) || table === "scope_change") {
      return {
        sql: `(SELECT "anchor_row"."project_id" FROM ${quoteIdentifier(table)} AS "anchor_row" WHERE "anchor_row"."id" = ?)`,
        params: [subject.rowId],
      };
    }
  } else {
    const values = subject.createValues;
    if (table === "comment_assignment") {
      return {
        sql: `(SELECT "anchor_comment"."project_id" FROM "comment" AS "anchor_comment" WHERE "anchor_comment"."id" = ?)`,
        params: [createValue(values, "comment_id")],
      };
    }
    if (table === "task" || table === "project_update" || isProjectRowTable(table)) {
      return { sql: "?", params: [createValue(values, "project_id")] };
    }
    if (isTaskRowTable(table)) {
      return projectOfTask({ sql: "?", params: [createValue(values, "task_id")] });
    }
    if (table === "comment") {
      return {
        sql: `COALESCE(
          (SELECT "anchor_task"."project_id" FROM "task" AS "anchor_task" WHERE "anchor_task"."id" = ?),
          (SELECT "anchor_update"."project_id" FROM "project_update" AS "anchor_update" WHERE "anchor_update"."id" = ?))`,
        params: [createValue(values, "task_id"), createValue(values, "project_update_id")],
      };
    }
  }
  throw new TypeError(`a project condition cannot be rendered for ${table}`);
}

/** The task the written row is or belongs to, resolved by the guard. */
function taskAnchor(subject: GuardedConditionSubject | undefined): RenderedAnchor {
  if (subject === undefined) {
    throw new TypeError("a task condition needs the written row");
  }
  const { table } = subject;
  if ("rowId" in subject) {
    if (table === "task") {
      return { sql: "?", params: [subject.rowId] };
    }
    if (isTaskRowTable(table)) {
      return taskOfStoredRow(table, subject.rowId);
    }
  } else if (isTaskRowTable(table)) {
    return { sql: "?", params: [createValue(subject.createValues, "task_id")] };
  }
  throw new TypeError(`a task condition cannot be rendered for ${table}`);
}

/**
 * `predicate` over the written row of `table` (`milestone` or `handover`) as
 * `"gate_row"`, which must be an update's stored row. An absent row never
 * holds. Binds the row id, then `predicateParams`.
 */
function storedRowGate(
  subject: GuardedConditionSubject | undefined,
  table: "milestone" | "handover",
  predicate: string,
  predicateParams: (string | null)[] = [],
): RenderedRootCondition {
  if (subject?.table !== table || !("rowId" in subject)) {
    throw new TypeError(`this condition needs an updated ${table} row`);
  }
  return {
    sql: `(EXISTS (SELECT 1 FROM ${quoteIdentifier(table)} AS "gate_row" WHERE "gate_row"."id" = ?
      AND ${predicate}))`,
    params: [subject.rowId, ...predicateParams],
  };
}

/**
 * `predicate` over the written row's project as `"gate_project"`; the
 * project anchor is bound once. An absent project never holds.
 */
function projectRowGate(subject: GuardedConditionSubject | undefined, predicate: string): RenderedRootCondition {
  const project = projectAnchor(subject);
  return {
    sql: `(EXISTS (SELECT 1 FROM "project" AS "gate_project" WHERE "gate_project"."id" = ${project.sql}
      AND ${predicate}))`,
    params: [...project.params],
  };
}

/** `"gate_row"."status"` is one of the JSON array bound next (non-text values never match). */
const GATE_ROW_STATUS_IN_JSON = `"gate_row"."status" IN (SELECT "wanted_status"."value" FROM json_each(?) AS "wanted_status"
          WHERE "wanted_status"."type" = 'text')`;

/** Team `teamSql` participates in project `projectSql` (both one SQL expression). */
function teamParticipates(projectSql: string, teamSql: string): string {
  return `EXISTS (SELECT 1 FROM "project_team" AS "participating_team"
          WHERE "participating_team"."project_id" = ${projectSql} AND "participating_team"."team_id" = ${teamSql})`;
}

/** The assigned comment's id: a create's value or the stored assignment's comment. */
function assignedCommentAnchor(subject: GuardedConditionSubject | undefined): RenderedAnchor {
  if (subject?.table !== "comment_assignment") {
    throw new TypeError("comment_assignable needs a comment_assignment write");
  }
  return "rowId" in subject
    ? {
        sql: `(SELECT "anchor_assignment"."comment_id" FROM "comment_assignment" AS "anchor_assignment" WHERE "anchor_assignment"."id" = ?)`,
        params: [subject.rowId],
      }
    : { sql: "?", params: [createValue(subject.createValues, "comment_id")] };
}

/** The validated values of a comment create; the comment kinds have no other subject. */
function commentCreateValues(subject: GuardedConditionSubject | undefined): Readonly<Record<string, unknown>> {
  if (subject === undefined || subject.table !== "comment" || !("createValues" in subject)) {
    throw new TypeError("a comment condition needs the values of a comment create");
  }
  return subject.createValues;
}

/**
 * The TASK-050 project predicate for one user, read at write time: an active
 * `member` who is the `owner`, the accountable owner, or in a participating
 * team (`project-visibility-sql.ts`, the single SQL text). Binds the user id,
 * then the project anchor.
 */
function projectVisibleToMember(userId: string, project: RenderedAnchor): RenderedRootCondition {
  const rendered = activeMemberSeesProjectSql({ sql: "?", params: [userId] }, project, "visible");
  return { sql: rendered.sql, params: [...rendered.params] };
}

/**
 * `predicate` over the written row's task as `"gate_task"`; the task anchor
 * is bound once, then `predicateParams`. An absent task never holds.
 */
function taskGate(
  subject: GuardedConditionSubject | undefined,
  predicate: string,
  predicateParams: string[] = [],
): RenderedRootCondition {
  const task = taskAnchor(subject);
  return {
    sql: `(EXISTS (SELECT 1 FROM "task" AS "gate_task" WHERE "gate_task"."id" = ${task.sql}
      AND ${predicate}))`,
    params: [...task.params, ...predicateParams],
  };
}

/**
 * The JavaScript `\s` class, so the SQL URL rule rejects the same whitespace
 * as `HTTP_URL_PATTERN` in `packages/shared` (`isReadyEvidence`). ASCII goes
 * into one short GLOB class; the non-ASCII code points are one `instr` each,
 * because D1 refuses a GLOB pattern longer than ~50 bytes ("pattern too complex").
 */
const ASCII_WHITESPACE_CODE_POINTS = [9, 10, 11, 12, 13, 32] as const;
const NON_ASCII_WHITESPACE_CODE_POINTS = [
  160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279,
] as const;

function noJsWhitespaceSql(column: string): string {
  return [
    `${column} NOT GLOB ('*[' || char(${ASCII_WHITESPACE_CODE_POINTS.join(", ")}) || ']*')`,
    ...NON_ASCII_WHITESPACE_CODE_POINTS.map((codePoint) => `instr(${column}, char(${codePoint})) = 0`),
  ].join("\n          AND ");
}

/**
 * SQL twin of `HTTP_URL_PATTERN` (`/^https?:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i`)
 * for one scheme: no whitespace anywhere, a non-empty authority (the text
 * after the scheme up to the first `/`, `?` or `#`) and no `@` in it.
 */
function httpUrlSql(column: string, scheme: "http://" | "https://"): string {
  const rest = `substr(${column}, ${scheme.length + 1})`;
  const at = `instr(${rest}, '@')`;
  return `(lower(substr(${column}, 1, ${scheme.length})) = '${scheme}'
              AND length(${column}) > ${scheme.length}
              AND substr(${column}, ${scheme.length + 1}, 1) NOT IN ('/', '?', '#', '@')
              AND (${at} = 0 OR substr(${rest}, 1, ${at} - 1) GLOB '*[/?#]*'))`;
}

const READY_URL_COLUMN = `"ready_url"."url"`;

const READY_EVIDENCE_PREDICATE = `(EXISTS (SELECT 1 FROM "task_evidence" AS "ready_url"
        WHERE "ready_url"."task_id" = "gate_task"."id" AND "ready_url"."kind" = 'external_url'
          AND "ready_url"."withdrawn_at" IS NULL
          AND ${noUnacceptedProvenanceSql("ready_url")}
          AND ${noJsWhitespaceSql(READY_URL_COLUMN)}
          AND (${httpUrlSql(READY_URL_COLUMN, "http://")}
            OR ${httpUrlSql(READY_URL_COLUMN, "https://")}))
      OR EXISTS (SELECT 1 FROM "task_evidence" AS "ready_file"
        INNER JOIN "file_revision" AS "ready_revision" ON "ready_revision"."id" = "ready_file"."file_revision_id"
        INNER JOIN "file_object" AS "ready_object" ON "ready_object"."id" = "ready_revision"."file_object_id"
        WHERE "ready_file"."task_id" = "gate_task"."id" AND "ready_file"."kind" = 'file_revision'
          AND "ready_file"."withdrawn_at" IS NULL AND "ready_object"."deleted_at" IS NULL
          AND ${noUnacceptedProvenanceSql("ready_file")})
      OR (EXISTS (SELECT 1 FROM "task_checklist_item" AS "ready_item"
          WHERE "ready_item"."task_id" = "gate_task"."id" AND "ready_item"."required" = 1)
        AND ${noIncompleteRequiredItem("ready_open_item")}))`;

function noIncompleteRequiredItem(alias: string): string {
  return `NOT EXISTS (SELECT 1 FROM "task_checklist_item" AS "${alias}"
          WHERE "${alias}"."task_id" = "gate_task"."id" AND "${alias}"."required" = 1
            AND "${alias}"."completed_at" IS NULL)`;
}

const NO_OPEN_REQUIRED_BLOCKER_PREDICATE = `NOT EXISTS (SELECT 1 FROM "blocker" AS "open_blocker"
        WHERE "open_blocker"."task_id" = "gate_task"."id" AND "open_blocker"."status" <> 'resolved'
          AND ("open_blocker"."required" = 1 OR "open_blocker"."critical" = 1))`;

/**
 * Non-closed projects that would lose their accountable owner's team access if
 * `userId` left team `teamId`: `teamId` participates, `userId` is the
 * accountable owner and not the workspace `owner`, and `userId` belongs to no
 * other participating team. Selects `"project"."id"` and `"project"."name"`;
 * bind `projectsLosingOwnerTeamParams(teamId, userId)`. Every column is
 * qualified, so the query also runs nested inside `UPDATE "team" … WHERE`.
 */
export const PROJECTS_LOSING_OWNER_TEAM_SQL = `SELECT "project"."id", "project"."name" FROM "project"
  INNER JOIN "project_team" AS "removed_team"
    ON "removed_team"."project_id" = "project"."id" AND "removed_team"."team_id" = ?
  WHERE "project"."owner_user_id" = ?
    AND "project"."lifecycle" NOT IN ('completed', 'canceled')
    AND NOT EXISTS (SELECT 1 FROM "member" AS "workspace_owner"
      WHERE "workspace_owner"."user_id" = "project"."owner_user_id" AND "workspace_owner"."role" = 'owner')
    AND NOT EXISTS (SELECT 1 FROM "project_team" AS "other_team"
      INNER JOIN "team_membership" AS "owner_membership"
        ON "owner_membership"."team_id" = "other_team"."team_id"
      WHERE "other_team"."project_id" = "project"."id"
        AND "other_team"."team_id" <> ?
        AND "owner_membership"."user_id" = "project"."owner_user_id")`;

export function projectsLosingOwnerTeamParams(teamId: string, userId: string): string[] {
  return [teamId, userId, teamId];
}

/**
 * Renders one condition for the root `WHERE` and for the read-only re-check.
 * `actorId` is the guard's identity and `subject` the written row: the
 * updated row's id, or a `GuardedConditionSubject` naming its table; neither
 * is a caller-chosen condition field. A root-row kind without a row id, or a
 * daily-execution kind without a subject table, throws.
 */
export function renderGuardedRootCondition(
  condition: GuardedRootCondition,
  actorId: string,
  subject?: string | GuardedConditionSubject,
): RenderedRootCondition {
  const rootId = typeof subject === "string" ? subject : subject !== undefined && "rowId" in subject ? subject.rowId : undefined;
  if (ROOT_ROW_CONDITION_KINDS.includes(condition.kind) && !isBoundedIdentifier(rootId)) {
    throw new TypeError(`root condition ${condition.kind} needs the updated row id`);
  }
  if (SUBJECT_CONDITION_KINDS.includes(condition.kind)) {
    if (typeof subject !== "object" || !isGuardedResourceTable(subject.table)) {
      throw new TypeError(`root condition ${condition.kind} needs the written row's table`);
    }
    if ("rowId" in subject && !isBoundedIdentifier(subject.rowId)) {
      throw new TypeError(`root condition ${condition.kind} needs the updated row id`);
    }
  }
  const rowId = rootId ?? "";
  const target = typeof subject === "object" ? subject : undefined;
  if (isConversationCondition(condition)) {
    if (target === undefined) {
      throw new TypeError(`root condition ${condition.kind} needs the written row's table`);
    }
    return renderConversationCondition(condition, actorId, target);
  }
  if (isProcessCondition(condition)) {
    if (target === undefined) {
      throw new TypeError(`root condition ${condition.kind} needs the written row's table`);
    }
    return renderProcessCondition(condition, actorId, target);
  }
  switch (condition.kind) {
    case "actor_is_owner":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "owner_actor"
          WHERE "owner_actor"."user_id" = ? AND "owner_actor"."role" = 'owner' AND "owner_actor"."status" = 'active'))`,
        params: [actorId],
      };
    case "integration_active": {
      if (target === undefined || !("rowId" in target)) {
        throw new TypeError("root condition integration_active needs the updated row");
      }
      return {
        sql: `(EXISTS (SELECT 1 FROM "${target.table}" AS "active_row"
          WHERE "active_row"."id" = ? AND "active_row"."status" = 'active'))`,
        params: [target.rowId],
      };
    }
    case "evidence_is_candidate": {
      if (target?.table !== "task_evidence" || !("rowId" in target)) {
        throw new TypeError("root condition evidence_is_candidate needs the updated evidence row");
      }
      return {
        sql: `(EXISTS (SELECT 1 FROM "task_evidence" AS "candidate_row"
          WHERE "candidate_row"."id" = ? AND "candidate_row"."withdrawn_at" IS NULL
            AND NOT (${noUnacceptedProvenanceSql("candidate_row")})))`,
        params: [target.rowId],
      };
    }
    case "actor_in_teams": {
      const teamIdsJson = JSON.stringify(condition.teamIds);
      // A listed value that is not a JSON string (e.g. `null`) counts as a
      // missing team, so it can never make `NOT IN` unknown and the list true.
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" WHERE "user_id" = ? AND "role" = 'owner' AND "status" = 'active')
          OR NOT EXISTS (SELECT 1 FROM json_each(?) AS "wanted"
            WHERE "wanted"."type" IS NOT 'text'
              OR "wanted"."value" NOT IN (SELECT "team_id" FROM "team_membership" WHERE "user_id" = ?)))`,
        params: [actorId, teamIdsJson, actorId],
      };
    }
    case "eligible_project_owner":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "candidate"
          WHERE "candidate"."user_id" = ? AND "candidate"."status" = 'active'
            AND ("candidate"."role" = 'owner'
              OR ("candidate"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership"
                  WHERE "team_membership"."user_id" = "candidate"."user_id"
                    AND "team_membership"."team_id" IN (SELECT "value" FROM json_each(?)))))))`,
        params: [condition.userId, JSON.stringify(condition.teamIds)],
      };
    case "active_member":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "added"
          WHERE "added"."user_id" = ? AND "added"."status" = 'active'))`,
        params: [condition.userId],
      };
    case "team_has_member":
      return {
        sql: `(EXISTS (SELECT 1 FROM "team_membership" AS "current_membership"
          WHERE "current_membership"."team_id" = ? AND "current_membership"."user_id" = ?))`,
        params: [rowId, condition.userId],
      };
    case "keeps_project_owners_in_teams":
      return {
        sql: `(NOT EXISTS (${PROJECTS_LOSING_OWNER_TEAM_SQL}))`,
        params: projectsLosingOwnerTeamParams(rowId, condition.userId),
      };
    case "eligible_project_owner_of_row": {
      const project = projectAnchor(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "candidate"
          WHERE "candidate"."user_id" = ? AND "candidate"."status" = 'active'
            AND ("candidate"."role" = 'owner'
              OR ("candidate"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership" AS "candidate_team"
                  INNER JOIN "project_team" AS "row_team"
                    ON "row_team"."team_id" = "candidate_team"."team_id"
                  WHERE "candidate_team"."user_id" = "candidate"."user_id"
                    AND "row_team"."project_id" = ${project.sql})))))`,
        params: [condition.userId, ...project.params],
      };
    }
    case "owns_only_listed_projects":
      // A listed value that is not a JSON string never matches a project id,
      // so it can never make `NOT IN` unknown and hide an owned project.
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM "project" AS "owned_project"
          WHERE "owned_project"."owner_user_id" IN (SELECT "owner_member"."user_id" FROM "member" AS "owner_member"
              WHERE "owner_member"."id" = ?)
            AND "owned_project"."lifecycle" NOT IN ('completed', 'canceled')
            AND "owned_project"."id" NOT IN (SELECT "listed"."value" FROM json_each(?) AS "listed"
              WHERE "listed"."type" = 'text')))`,
        params: [rowId, JSON.stringify(condition.projectIds)],
      };
    case "actor_sees_project":
      return projectVisibleToMember(actorId, projectAnchor(target));
    case "eligible_task_member":
      return projectVisibleToMember(condition.userId, projectAnchor(target));
    case "project_accepts_task_writes": {
      const project = projectAnchor(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "project" AS "writable_project"
          WHERE "writable_project"."id" = ${project.sql}
            AND "writable_project"."lifecycle" IN (${TASK_WRITABLE_PROJECT_LIFECYCLES.map((lifecycle) => `'${lifecycle}'`).join(", ")})))`,
        params: project.params,
      };
    }
    case "task_in_statuses":
      // A listed value that is not a JSON string never matches a status.
      return taskGate(
        target,
        `"gate_task"."status" IN (SELECT "wanted_status"."value" FROM json_each(?) AS "wanted_status"
          WHERE "wanted_status"."type" = 'text')`,
        [JSON.stringify(condition.statuses)],
      );
    case "task_has_ready_evidence":
      return taskGate(target, READY_EVIDENCE_PREDICATE);
    case "task_criteria_satisfied":
      return taskGate(target, noIncompleteRequiredItem("criteria_item"));
    case "task_no_open_required_blocker":
      return taskGate(target, NO_OPEN_REQUIRED_BLOCKER_PREDICATE);
    case "comment_parent_open": {
      const values = commentCreateValues(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "task" AS "open_task" WHERE "open_task"."id" = ?)
          OR EXISTS (SELECT 1 FROM "project_update" AS "open_update"
            WHERE "open_update"."id" = ? AND "open_update"."status" = 'posted'))`,
        params: [createValue(values, "task_id"), createValue(values, "project_update_id")],
      };
    }
    case "actor_sees_handover":
      return projectVisibleToMember(actorId, projectAnchor(target));
    case "project_owner_in_teams":
      // A listed value that is not a JSON string never matches a team.
      return {
        sql: `(EXISTS (SELECT 1 FROM "project" AS "owned_project"
          INNER JOIN "member" AS "project_owner" ON "project_owner"."user_id" = "owned_project"."owner_user_id"
          WHERE "owned_project"."id" = ?
            AND ("project_owner"."role" = 'owner'
              OR ("project_owner"."status" = 'active'
                AND EXISTS (SELECT 1 FROM "team_membership" AS "owner_team"
                  WHERE "owner_team"."user_id" = "project_owner"."user_id"
                    AND "owner_team"."team_id" IN (SELECT "listed"."value" FROM json_each(?) AS "listed"
                      WHERE "listed"."type" = 'text'))))))`,
        params: [rowId, JSON.stringify(condition.teamIds)],
      };
    case "project_owner_approval_satisfied": {
      const project = projectAnchor(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "project" AS "approval_project"
          WHERE "approval_project"."id" = ${project.sql}
            AND ("approval_project"."requires_owner_approval" = 0
              OR EXISTS (SELECT 1 FROM "member" AS "approver"
                WHERE "approver"."user_id" = ? AND "approver"."status" = 'active' AND "approver"."role" = 'owner'))))`,
        params: [...project.params, actorId],
      };
    }
    case "client_journey_leader": {
      const visible = activeMemberSeesProjectSql({ sql: "?", params: [actorId] }, projectAnchor(target), "client_leader");
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "client_leader_actor"
          WHERE "client_leader_actor"."user_id" = ? AND "client_leader_actor"."status" = 'active'
            AND "client_leader_actor"."role" IN (${CLIENT_JOURNEY_LEADER_ROLES.map((role) => `'${role}'`).join(", ")}))
          AND ${visible.sql})`,
        params: [actorId, ...visible.params],
      };
    }
    case "project_not_archived":
      return projectRowGate(target, `"gate_project"."archived_at" IS NULL`);
    case "project_archived":
      return projectRowGate(target, `"gate_project"."archived_at" IS NOT NULL`);
    case "project_closed":
      return projectRowGate(
        target,
        `"gate_project"."lifecycle" IN (${ARCHIVABLE_PROJECT_LIFECYCLES.map((lifecycle) => `'${lifecycle}'`).join(", ")})`,
      );
    case "client_sources_unchanged":
      return clientSourcesUnchangedSql(projectAnchor(target), condition.signature);
    case "client_assets_publishable": {
      // A listed value that is not a JSON string is never publishable.
      const project = projectAnchor(target);
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM json_each(?) AS "wanted_revision"
          WHERE "wanted_revision"."type" IS NOT 'text'
            OR NOT ${publishableFileRevisionSql(`"wanted_revision"."value"`, project.sql)}))`,
        params: [JSON.stringify(condition.fileRevisionIds), ...project.params],
      };
    }
    case "publication_of_journey": {
      const project = projectAnchor(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "client_publication" AS "journey_publication"
          WHERE "journey_publication"."id" = ? AND "journey_publication"."project_id" = ${project.sql}
            AND NOT EXISTS (SELECT 1 FROM "client_publication_withdrawal" AS "journey_withdrawal"
              WHERE "journey_withdrawal"."publication_id" = "journey_publication"."id")))`,
        params: [condition.publicationId, ...project.params],
      };
    }
    case "publication_is_current": {
      const project = projectAnchor(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "client_journey" AS "current_journey"
          WHERE "current_journey"."project_id" = ${project.sql} AND "current_journey"."current_publication_id" = ?
            AND NOT EXISTS (SELECT 1 FROM "client_publication_withdrawal" AS "current_withdrawal"
              WHERE "current_withdrawal"."publication_id" = "current_journey"."current_publication_id")))`,
        params: [...project.params, condition.publicationId],
      };
    }
    case "project_active_share_links_listed": {
      // A listed value that is not a JSON string never matches a link, so it
      // can never make `NOT IN` unknown and hide an unlisted active link.
      const project = projectAnchor(target);
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM "share_link" AS "unlisted_link"
          WHERE "unlisted_link"."project_id" = ${project.sql} AND "unlisted_link"."status" = 'active'
            AND "unlisted_link"."id" NOT IN (SELECT "listed_link"."value" FROM json_each(?) AS "listed_link"
              WHERE "listed_link"."type" = 'text')))`,
        params: [...project.params, JSON.stringify(condition.linkIds)],
      };
    }
    case "share_link_count_below": {
      const project = projectAnchor(target);
      return {
        sql: `((SELECT COUNT(*) FROM "share_link" AS "counted_link"
          WHERE "counted_link"."project_id" = ${project.sql} AND "counted_link"."status" = 'active') < ${SHARE_LINK_ACTIVE_MAX})`,
        params: [...project.params],
      };
    }
    case "milestone_tasks_done":
      return storedRowGate(
        target,
        "milestone",
        `NOT EXISTS (SELECT 1 FROM "milestone_task" AS "done_link"
          INNER JOIN "task" AS "done_task" ON "done_task"."id" = "done_link"."task_id"
          WHERE "done_link"."milestone_id" = "gate_row"."id" AND "done_link"."required" = 1
            AND "done_task"."status" <> 'canceled'
            AND ("done_task"."status" <> 'done'
              OR EXISTS (SELECT 1 FROM "blocker" AS "done_blocker"
                WHERE "done_blocker"."task_id" = "done_task"."id" AND "done_blocker"."status" <> 'resolved'
                  AND ("done_blocker"."required" = 1 OR "done_blocker"."critical" = 1))))`,
      );
    case "milestone_in_statuses":
      return storedRowGate(target, "milestone", GATE_ROW_STATUS_IN_JSON, [JSON.stringify(condition.statuses)]);
    case "handover_in_statuses":
      return storedRowGate(target, "handover", GATE_ROW_STATUS_IN_JSON, [JSON.stringify(condition.statuses)]);
    case "handover_receiver_eligible":
      return storedRowGate(
        target,
        "handover",
        `EXISTS (SELECT 1 FROM "member" AS "receiving_leader"
          WHERE "receiving_leader"."user_id" = ? AND "receiving_leader"."status" = 'active'
            AND ("receiving_leader"."role" = 'owner'
              OR ("receiving_leader"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership" AS "receiving_membership"
                  WHERE "receiving_membership"."team_id" = "gate_row"."receiving_team_id"
                    AND "receiving_membership"."user_id" = "receiving_leader"."user_id"))))`,
        [actorId],
      );
    case "handover_sender_eligible":
      return storedRowGate(
        target,
        "handover",
        `EXISTS (SELECT 1 FROM "member" AS "sending_actor"
          WHERE "sending_actor"."user_id" = ? AND "sending_actor"."status" = 'active'
            AND ("sending_actor"."role" = 'owner'
              OR ("sending_actor"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership" AS "sending_membership"
                  WHERE "sending_membership"."team_id" = "gate_row"."sending_team_id"
                    AND "sending_membership"."user_id" = "sending_actor"."user_id"))
              OR ("gate_row"."created_by_user_id" = "sending_actor"."user_id"
                AND ${GATE_ROW_STATUS_IN_JSON})))`,
        [actorId, JSON.stringify(condition.creatorStatuses)],
      );
    case "comment_assignment_actor_eligible": {
      if (target?.table !== "comment_assignment" || !("rowId" in target)) {
        throw new TypeError("comment_assignment_actor_eligible needs an updated comment_assignment row");
      }
      const assigner =
        condition.allowAssigner === true
          ? `
              OR "gate_assignment"."assigned_by_user_id" = "assignment_actor"."user_id"`
          : "";
      return {
        sql: `(EXISTS (SELECT 1 FROM "comment_assignment" AS "gate_assignment"
          INNER JOIN "member" AS "assignment_actor" ON "assignment_actor"."user_id" = ?
          WHERE "gate_assignment"."id" = ? AND "assignment_actor"."status" = 'active'
            AND ("assignment_actor"."role" IN (${COMMENT_ASSIGNMENT_LEADER_ROLES.map((role) => `'${role}'`).join(", ")})
              OR "gate_assignment"."assignee_user_id" = "assignment_actor"."user_id"${assigner})))`,
        params: [actorId, target.rowId],
      };
    }
    case "handover_teams_participate": {
      if (target !== undefined && "createValues" in target) {
        const values = target.createValues;
        const projectId = createValue(values, "project_id");
        return {
          sql: `(${teamParticipates("?", "?")}
          AND ${teamParticipates("?", "?")})`,
          params: [
            projectId,
            createValue(values, "sending_team_id"),
            projectId,
            createValue(values, "receiving_team_id"),
          ],
        };
      }
      return storedRowGate(
        target,
        "handover",
        `${teamParticipates(`"gate_row"."project_id"`, `"gate_row"."sending_team_id"`)}
          AND ${teamParticipates(`"gate_row"."project_id"`, `"gate_row"."receiving_team_id"`)}`,
      );
    }
    case "comment_assignable": {
      const assigned = assignedCommentAnchor(target);
      return {
        sql: `(EXISTS (SELECT 1 FROM "comment" AS "assignable_comment"
          INNER JOIN "project" AS "assignable_project" ON "assignable_project"."id" = "assignable_comment"."project_id"
          WHERE "assignable_comment"."id" = ${assigned.sql} AND "assignable_comment"."reply_to_comment_id" IS NULL
            AND "assignable_project"."lifecycle" IN (${TASK_WRITABLE_PROJECT_LIFECYCLES.map((lifecycle) => `'${lifecycle}'`).join(", ")})
            AND ("assignable_comment"."task_id" IS NOT NULL
              OR EXISTS (SELECT 1 FROM "project_update" AS "assignable_update"
                WHERE "assignable_update"."id" = "assignable_comment"."project_update_id"
                  AND "assignable_update"."status" = 'posted'))))`,
        params: assigned.params,
      };
    }
    case "task_actor_eligible": {
      const reviewer =
        condition.allowReviewer === true
          ? `
              OR ("gate_task"."reviewer_user_id" = "task_actor"."user_id"
                AND "gate_task"."assignee_user_id" IS NOT "task_actor"."user_id")`
          : "";
      const notAssignee =
        condition.refuseAssignee === true
          ? `
            AND "gate_task"."assignee_user_id" IS NOT "task_actor"."user_id"`
          : "";
      return taskGate(
        target,
        `EXISTS (SELECT 1 FROM "member" AS "task_actor"
          WHERE "task_actor"."user_id" = ? AND "task_actor"."status" = 'active'${notAssignee}
            AND ("task_actor"."role" IN (${TASK_LEADER_ROLES.map((role) => `'${role}'`).join(", ")})${reviewer}))`,
        [actorId],
      );
    }
    case "task_predecessors_complete":
      return taskGate(
        target,
        `NOT EXISTS (SELECT 1 FROM "task_dependency" AS "open_link"
          INNER JOIN "task" AS "open_predecessor" ON "open_predecessor"."id" = "open_link"."predecessor_task_id"
          WHERE "open_link"."successor_task_id" = "gate_task"."id"
            AND "open_predecessor"."status" NOT IN (${TASK_COMPLETE_PREDECESSOR_STATUSES.map((status) => `'${status}'`).join(", ")}))`,
      );
    case "task_dependency_acyclic": {
      // `UNION` (not `UNION ALL`) keeps each reached task once, so the walk
      // ends on any graph; it starts at the written task itself, which also
      // refuses a self link. The seed binds the task anchor, never an outer
      // column, so the CTE is not correlated.
      const task = taskAnchor(target);
      return {
        sql: `(NOT EXISTS (WITH RECURSIVE "reached"("task_id") AS (
            SELECT ${task.sql}
            UNION
            SELECT "reach_link"."successor_task_id" FROM "task_dependency" AS "reach_link"
              INNER JOIN "reached" ON "reach_link"."predecessor_task_id" = "reached"."task_id")
          SELECT 1 FROM "reached" WHERE "reached"."task_id" = ?))`,
        params: [...task.params, condition.predecessorTaskId],
      };
    }
    case "task_reopen_successors_covered": {
      // Non-recursive on purpose: every link out of the written task or a
      // listed successor whose successor is `done`/`in_review` must land on a
      // listed task. A listed value that is not a JSON string never matches,
      // so it can never make `NOT IN` unknown and hide an unlisted task.
      const task = taskAnchor(target);
      const successorIdsJson = JSON.stringify(condition.successorIds);
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM "task_dependency" AS "reopen_link"
          INNER JOIN "task" AS "reopen_successor" ON "reopen_successor"."id" = "reopen_link"."successor_task_id"
          WHERE ("reopen_link"."predecessor_task_id" = ${task.sql}
              OR "reopen_link"."predecessor_task_id" IN (SELECT "covered_pred"."value" FROM json_each(?) AS "covered_pred"
                WHERE "covered_pred"."type" = 'text'))
            AND "reopen_successor"."status" IN ('done', 'in_review')
            AND "reopen_successor"."id" <> ${task.sql}
            AND "reopen_successor"."id" NOT IN (SELECT "covered_succ"."value" FROM json_each(?) AS "covered_succ"
              WHERE "covered_succ"."type" = 'text')))`,
        params: [...task.params, successorIdsJson, ...task.params, successorIdsJson],
      };
    }
    case "task_reopen_milestones_covered": {
      const task = taskAnchor(target);
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM "milestone_task" AS "reopen_mt"
          INNER JOIN "milestone" AS "reopen_milestone" ON "reopen_milestone"."id" = "reopen_mt"."milestone_id"
          WHERE "reopen_mt"."required" = 1 AND "reopen_milestone"."status" = 'verified'
            AND ("reopen_mt"."task_id" = ${task.sql}
              OR "reopen_mt"."task_id" IN (SELECT "covered_task"."value" FROM json_each(?) AS "covered_task"
                WHERE "covered_task"."type" = 'text'))
            AND "reopen_milestone"."id" NOT IN (SELECT "covered_milestone"."value" FROM json_each(?) AS "covered_milestone"
              WHERE "covered_milestone"."type" = 'text')))`,
        params: [...task.params, JSON.stringify(condition.successorIds), JSON.stringify(condition.milestoneIds)],
      };
    }
    case "comment_reply_target": {
      // `IS ?` matches the parent column that is NULL on both comments too,
      // so the target must sit on exactly the same task or update.
      const values = commentCreateValues(target);
      const replyToCommentId = createValue(values, "reply_to_comment_id");
      return {
        sql: `(? IS NULL OR EXISTS (SELECT 1 FROM "comment" AS "reply_target"
          WHERE "reply_target"."id" = ? AND "reply_target"."reply_to_comment_id" IS NULL
            AND "reply_target"."task_id" IS ? AND "reply_target"."project_update_id" IS ?))`,
        params: [
          replyToCommentId,
          replyToCommentId,
          createValue(values, "task_id"),
          createValue(values, "project_update_id"),
        ],
      };
    }
    default:
      throw new TypeError(`unknown root condition ${String((condition as { kind: unknown }).kind)}`);
  }
}
