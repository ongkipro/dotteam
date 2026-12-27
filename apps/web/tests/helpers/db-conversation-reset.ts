import { env } from "cloudflare:workers";

// TASK-111 conversation tables (0009), children before parents because D1
// enforces foreign keys: alerts, saves, mentions, task sources and thread
// subscriptions point at messages, messages and read progress at rooms. The
// older `notification` leads the list because its message alerts do too. Call
// before `resetCoordinationTables()`, `resetExecutionTables()` and
// `resetDomainTables()`, which delete the tasks, projects, teams and users
// these rows reference.
export const CONVERSATION_TABLES_CHILD_FIRST = [
  "notification",
  "message_task_source",
  "message_save",
  "message_mention",
  "thread_subscription",
  "conversation_read_state",
  "conversation_rate_limit",
  "message",
  "conversation",
] as const;

export async function resetConversationTables(): Promise<void> {
  await env.DB.batch(
    CONVERSATION_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
