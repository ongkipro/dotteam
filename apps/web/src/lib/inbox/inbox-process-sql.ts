import { openProjectSql } from "../permissions/conversation-access-sql";
import { intakeReadableSql } from "../permissions/intake-visibility-sql";
import { activeMemberSeesProjectSql, type RenderedVisibilitySql } from "../permissions/project-visibility-sql";
import { activePersonSql, projectRightSql, scopeLedSql, scopeReadableSql } from "../permissions/scope-visibility-sql";

// The SQL text of `KP-R6` for the eight Inbox kinds of workflow runs and
// requests (TASK-198, AC-14, DEC-041): when such an item exists for its
// recipient, and when an action item is solved. It judges the unaliased
// `notification` row of the statement around it by the rows as they are now,
// so the list, the count and both mark-read updates share one rule. It binds
// nothing. Who reads and who decides comes from the `KP-R1` predicates.

const RECIPIENT: RenderedVisibilitySql = { sql: `"notification"."recipient_user_id"`, params: [] };

const column = (sql: string): RenderedVisibilitySql => ({ sql, params: [] });

const moduleOnSql = (moduleId: "workflows" | "requests") =>
  `EXISTS (SELECT 1 FROM "workspace_module" AS "inbox_module" WHERE "inbox_module"."id" = '${moduleId}' AND "inbox_module"."enabled" = 1)`;

/**
 * The item is about a run or a request, its module is on, and its recipient
 * may read its source: the run; the request, for `request_decided` also with a
 * hidden project; for the other request kinds the request with a project they
 * see or none. A scope change is in the project of its request, so the same
 * rule covers it.
 *
 * D1 refuses an expression deeper than 100, and a nested `WHERE` adds to the
 * depth of every statement around it, but not across a `FROM` subquery, so
 * each source stands in `EXISTS (SELECT 1 FROM (...))`.
 */
export const processItemVisibleSql = `(("notification"."workflow_run_id" IS NOT NULL AND ${moduleOnSql("workflows")}
    AND EXISTS (SELECT 1 FROM (SELECT 1 FROM "workflow_run" AS "source_run"
      WHERE "source_run"."id" = "notification"."workflow_run_id"
        AND ${scopeReadableSql("source_run", RECIPIENT, "inbox_run").sql})))
  OR ("notification"."intake_item_id" IS NOT NULL AND ${moduleOnSql("requests")}
    AND EXISTS (SELECT 1 FROM (SELECT 1 FROM "intake_item" AS "source_request"
      WHERE "source_request"."id" = "notification"."intake_item_id"
        AND ${intakeReadableSql("source_request", RECIPIENT, "inbox_request").sql}
        AND ("notification"."kind" = 'request_decided' OR "source_request"."project_id" IS NULL
          OR ${activeMemberSeesProjectSql(RECIPIENT, column(`"source_request"."project_id"`), "inbox_source").sql})))))`;

/** Aliases under which the list joins the source rows of an item. */
export const PROCESS_ITEM_ALIASES = {
  run: "item_run",
  step: "item_step",
  stepText: "item_step_text",
  request: "item_request",
  scopeChange: "item_change",
  /** The project of the run or request, joined only when {@link itemProjectVisibleSql} holds. */
  project: "item_project",
  team: "item_team",
} as const;

/** The recipient sees the project `"item_project"` now; a join condition, so the row of a hidden project is never read. */
export const itemProjectVisibleSql = activeMemberSeesProjectSql(RECIPIENT, column(`"item_project"."id"`), "inbox_label").sql;

const projectClosedSql = `("item_project"."id" IS NOT NULL AND NOT ${openProjectSql("item_project")})`;

/** The source began a newer state, attempt or assignment after the item was made. */
const newerStateSql = (source: "item_run" | "item_step" | "item_request") =>
  `("notification"."source_version" IS NOT NULL AND "${source}"."state_version" > "notification"."source_version")`;

const stepSolvedSql = `${newerStateSql("item_step")} OR "item_run"."status" = 'canceled' OR ${projectClosedSql}`;

const isOwnerSql = (person: string) => `"${person}"."role" = 'owner'`;

/** The Decide column of `KP-R1` for a step in review: the `owner`, or a scope leader with a listed role who did not submit it. */
const mayDecideStepSql = activePersonSql(
  RECIPIENT,
  ["item_run", "item_step", "item_step_text"],
  "inbox_judge",
  (person) => `(${isOwnerSql(person)}
      OR (${scopeLedSql("item_run", column(`"${person}"."user_id"`), "inbox_lead").sql}
        AND EXISTS (SELECT 1 FROM json_each("item_step_text"."approver_roles_json") AS "inbox_listed" WHERE "inbox_listed"."value" = "${person}"."role")
        AND "item_step"."submitted_by_user_id" IS NOT "${person}"."user_id"))`,
).sql;

/** The recipient is the triage owner: the accountable owner while they lead the project, otherwise the workspace `owner`. */
const isTriageOwnerSql = `(CASE WHEN ${
  activePersonSql(column(`"item_project"."owner_user_id"`), ["item_project"], "inbox_account", (person) =>
    projectRightSql("lead", `"item_project"."id"`, person, "inbox_account"),
  ).sql
} THEN "item_project"."owner_user_id" = "notification"."recipient_user_id"
    ELSE ${activePersonSql(RECIPIENT, [], "inbox_workspace", isOwnerSql).sql} END)`;

/** A leader of the project decides a scope change, only the `owner` when the project asks for that. */
const mayDecideScopeChangeSql = activePersonSql(
  RECIPIENT,
  ["item_change", "item_project"],
  "inbox_decider",
  (person) => `(${projectRightSql("lead", `"item_change"."project_id"`, person, "inbox_decider")}
      AND ("item_project"."requires_owner_approval" = 0 OR ${isOwnerSql(person)}))`,
).sql;

/**
 * `WHEN` arms of the derived `resolved` for the six action kinds, over the
 * joined rows of {@link PROCESS_ITEM_ALIASES}. A scope change never returns to
 * an earlier state, so it has no `state_version` to compare.
 */
export const processResolvedArmsSql = `WHEN 'workflow_step_assigned' THEN ("item_step"."status" <> 'active' OR "item_step"."assignee_user_id" <> "notification"."recipient_user_id" OR ${stepSolvedSql})
  WHEN 'workflow_step_returned' THEN ("item_step"."status" <> 'active' OR "item_step"."assignee_user_id" <> "notification"."recipient_user_id" OR ${stepSolvedSql})
  WHEN 'workflow_step_review_requested' THEN ("item_step"."status" <> 'in_review' OR NOT ${mayDecideStepSql} OR ${stepSolvedSql})
  WHEN 'workflow_run_failed' THEN ("item_run"."status" <> 'failed' OR "item_run"."owner_user_id" <> "notification"."recipient_user_id" OR ${newerStateSql("item_run")} OR ${projectClosedSql})
  WHEN 'request_triage_requested' THEN ("item_request"."status" NOT IN ('captured', 'triage') OR NOT ${isTriageOwnerSql} OR ${newerStateSql("item_request")} OR ${projectClosedSql})
  WHEN 'scope_change_decision_requested' THEN ("item_change"."status" <> 'proposed' OR NOT ${mayDecideScopeChangeSql} OR ${projectClosedSql})`;
