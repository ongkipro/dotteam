// Row counts the TASK-041/TASK-066 seed reports and its tests compare: every
// table the seed or the services it calls write. No imports, so the Worker-typed seed
// and the Node-side CLI tests share one query.

export const SEED_COUNTED_TABLES = [
  "user",
  "account",
  "member",
  "session",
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
] as const;

export type SeedTableCounts = Record<(typeof SEED_COUNTED_TABLES)[number], number>;

/** One row with one count column per table in {@link SEED_COUNTED_TABLES}. */
export const SEED_COUNTS_SQL = `SELECT ${SEED_COUNTED_TABLES.map(
  (table) => `(SELECT COUNT(*) FROM "${table}") AS "${table}"`,
).join(", ")}`;
