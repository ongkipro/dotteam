// Row counts the TASK-041/TASK-066/TASK-085 seed reports and its tests
// compare: every table of migrations 0000-0008 (the 0000 spike tables were
// dropped in 0004), so a second run proves it wrote no row anywhere. No
// imports, so the Worker-typed seed and the Node-side CLI tests share one query.

export const SEED_COUNTED_TABLES = [
  "user",
  "account",
  "member",
  "session",
  "verification",
  "auth_rate_limit",
  "invitation",
  "team",
  "team_membership",
  "project",
  "project_team",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "task",
  "task_activity",
  "task_checklist_item",
  "task_evidence",
  "blocker",
  "comment",
  "comment_mention",
  "project_update",
  "project_update_revision",
  "project_update_task",
  "daily_checkin",
  "daily_checkin_task",
  "notification",
  "upload_reservation",
  "file_object",
  "file_revision",
  "project_lifecycle_event",
  "project_baseline",
  "milestone",
  "project_baseline_milestone",
  "milestone_task",
  "project_period_kpi",
  "project_health_override",
  "task_dependency",
  "handover",
  "handover_task",
  "handover_event",
  "comment_assignment",
  "job_run",
  "outbox_dispatch_receipt",
  "client_journey",
  "client_publication",
  "client_publication_asset",
  "client_publication_withdrawal",
  "client_asset_withdrawal",
  "client_external_approval",
  "share_link",
  "personal_access_token",
  "github_repo_mapping",
  "integration_receipt",
  "task_evidence_provenance",
] as const;

export type SeedTableCounts = Record<(typeof SEED_COUNTED_TABLES)[number], number>;

/** One row with one count column per table in {@link SEED_COUNTED_TABLES}. */
export const SEED_COUNTS_SQL = `SELECT ${SEED_COUNTED_TABLES.map(
  (table) => `(SELECT COUNT(*) FROM "${table}") AS "${table}"`,
).join(", ")}`;
