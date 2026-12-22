-- TASK-076 domain schema v3 (B03-L1-03), hand-edited from drizzle-kit 0.31.11 output (Lane 1):
-- drizzle-kit rebuilt the referenced parent `project` table (a new CHECK forces its table
-- recreate) and emitted PRAGMA foreign_keys=OFF/ON, a no-op inside the D1 migration
-- transaction. Edits: one PRAGMA defer_foreign_keys = on (never switched off, so COMMIT still
-- checks every deferred foreign key); `project` and `project_update` only gain columns through
-- ALTER TABLE ... ADD COLUMN with their CHECK inline (SQLite keeps the constraint name, and the
-- Drizzle snapshot keeps the table-level check of the same name); only the unreferenced leaves
-- `notification` and `task_activity` are rebuilt, copying every existing row and recreating
-- every existing index; each copy keeps the old `rowid` (activity reads break same-second ties
-- by `rowid`), and the `notification` copy lists only the 0005 columns (`handover_id` starts
-- NULL).
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `comment_assignment` (
	`id` text PRIMARY KEY NOT NULL,
	`comment_id` text NOT NULL,
	`project_id` text NOT NULL,
	`assignee_user_id` text NOT NULL,
	`assigned_by_user_id` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`acknowledged_at` text,
	`resolved_at` text,
	`resolved_by_user_id` text,
	`reopen_reason` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`comment_id`) REFERENCES `comment`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignee_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "comment_assignment_status_check" CHECK("status" IN ('open', 'acknowledged', 'resolved')),
	CONSTRAINT "comment_assignment_acknowledged_check" CHECK("status" <> 'acknowledged' OR "acknowledged_at" IS NOT NULL),
	CONSTRAINT "comment_assignment_resolution_check" CHECK(("status" = 'resolved') = ("resolved_at" IS NOT NULL) AND ("resolved_at" IS NULL) = ("resolved_by_user_id" IS NULL)),
	CONSTRAINT "comment_assignment_reopen_reason_check" CHECK("reopen_reason" IS NULL OR length("reopen_reason") BETWEEN 1 AND 1000),
	CONSTRAINT "comment_assignment_version_check" CHECK("version" >= 1),
	CONSTRAINT "comment_assignment_acknowledged_at_check" CHECK("acknowledged_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "acknowledged_at")),
	CONSTRAINT "comment_assignment_resolved_at_check" CHECK("resolved_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "resolved_at")),
	CONSTRAINT "comment_assignment_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "comment_assignment_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `comment_assignment_comment_id_uq` ON `comment_assignment` (`comment_id`);--> statement-breakpoint
CREATE INDEX `comment_assignment_assignee_user_id_status_idx` ON `comment_assignment` (`assignee_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `comment_assignment_last_mutation_id_idx` ON `comment_assignment` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `handover` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`title_normalized` text NOT NULL,
	`sending_team_id` text NOT NULL,
	`receiving_team_id` text NOT NULL,
	`custody_team_id` text NOT NULL,
	`deliverables` text DEFAULT '' NOT NULL,
	`acceptance_criteria` text DEFAULT '' NOT NULL,
	`pending_items` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_by_user_id` text NOT NULL,
	`offered_at` text,
	`acknowledged_at` text,
	`escalated_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sending_team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`receiving_team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`custody_team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "handover_title_check" CHECK(length("title") BETWEEN 1 AND 200),
	CONSTRAINT "handover_deliverables_check" CHECK("deliverables" IS NULL OR length("deliverables") <= 4000),
	CONSTRAINT "handover_acceptance_criteria_check" CHECK("acceptance_criteria" IS NULL OR length("acceptance_criteria") <= 4000),
	CONSTRAINT "handover_pending_items_check" CHECK("pending_items" IS NULL OR length("pending_items") <= 4000),
	CONSTRAINT "handover_status_check" CHECK("status" IN ('draft', 'offered', 'changes_requested', 'acknowledged', 'closed', 'canceled')),
	CONSTRAINT "handover_teams_check" CHECK("sending_team_id" <> "receiving_team_id"),
	CONSTRAINT "handover_custody_check" CHECK("custody_team_id" = CASE WHEN "status" IN ('acknowledged', 'closed') THEN "receiving_team_id" ELSE "sending_team_id" END),
	CONSTRAINT "handover_offered_check" CHECK(CASE "status" WHEN 'draft' THEN "offered_at" IS NULL WHEN 'canceled' THEN 1 ELSE "offered_at" IS NOT NULL END),
	CONSTRAINT "handover_acknowledged_check" CHECK(("status" IN ('acknowledged', 'closed')) = ("acknowledged_at" IS NOT NULL)),
	CONSTRAINT "handover_escalated_check" CHECK("escalated_at" IS NULL OR "offered_at" IS NOT NULL),
	CONSTRAINT "handover_version_check" CHECK("version" >= 1),
	CONSTRAINT "handover_offered_at_check" CHECK("offered_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "offered_at")),
	CONSTRAINT "handover_acknowledged_at_check" CHECK("acknowledged_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "acknowledged_at")),
	CONSTRAINT "handover_escalated_at_check" CHECK("escalated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "escalated_at")),
	CONSTRAINT "handover_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "handover_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `handover_project_id_status_offered_at_idx` ON `handover` (`project_id`,`status`,`offered_at`);--> statement-breakpoint
CREATE INDEX `handover_last_mutation_id_idx` ON `handover` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `handover_event` (
	`id` text PRIMARY KEY NOT NULL,
	`handover_id` text NOT NULL,
	`kind` text NOT NULL,
	`actor_user_id` text,
	`reason` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`handover_id`) REFERENCES `handover`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "handover_event_kind_check" CHECK("kind" IN ('created', 'updated', 'offered', 'changes_requested', 'acknowledged', 'closed', 'canceled', 'escalated')),
	CONSTRAINT "handover_event_actor_check" CHECK("actor_user_id" IS NOT NULL OR "kind" = 'escalated'),
	CONSTRAINT "handover_event_reason_check" CHECK("reason" IS NULL OR length("reason") BETWEEN 1 AND 1000),
	CONSTRAINT "handover_event_changes_reason_check" CHECK("kind" <> 'changes_requested' OR "reason" IS NOT NULL),
	CONSTRAINT "handover_event_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `handover_event_handover_id_created_at_idx` ON `handover_event` (`handover_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `handover_task` (
	`handover_id` text NOT NULL,
	`task_id` text NOT NULL,
	PRIMARY KEY(`handover_id`, `task_id`),
	FOREIGN KEY (`handover_id`) REFERENCES `handover`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `handover_task_task_id_idx` ON `handover_task` (`task_id`);--> statement-breakpoint
CREATE TABLE `job_run` (
	`id` text PRIMARY KEY NOT NULL,
	`job_name` text NOT NULL,
	`trigger` text NOT NULL,
	`triggered_by_user_id` text,
	`status` text DEFAULT 'running' NOT NULL,
	`processed_count` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`triggered_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "job_run_job_name_check" CHECK("job_name" IN ('outbox_dispatch', 'handover_escalation', 'orphan_upload_cleanup', 'ephemeral_retention_cleanup')),
	CONSTRAINT "job_run_trigger_check" CHECK("trigger" IN ('scheduled', 'manual')),
	CONSTRAINT "job_run_triggered_by_check" CHECK(("trigger" = 'manual') = ("triggered_by_user_id" IS NOT NULL)),
	CONSTRAINT "job_run_status_check" CHECK("status" IN ('running', 'succeeded', 'failed')),
	CONSTRAINT "job_run_processed_count_check" CHECK("processed_count" >= 0),
	CONSTRAINT "job_run_error_message_check" CHECK("error_message" IS NULL OR ("status" = 'failed' AND length("error_message") BETWEEN 1 AND 1000)),
	CONSTRAINT "job_run_finished_check" CHECK(("status" = 'running') = ("finished_at" IS NULL) AND ("finished_at" IS NULL OR "finished_at" >= "started_at")),
	CONSTRAINT "job_run_started_at_check" CHECK("started_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "started_at")),
	CONSTRAINT "job_run_finished_at_check" CHECK("finished_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "finished_at"))
);
--> statement-breakpoint
CREATE INDEX `job_run_job_name_started_at_idx` ON `job_run` (`job_name`,`started_at`);--> statement-breakpoint
CREATE TABLE `milestone` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`criteria` text DEFAULT '' NOT NULL,
	`weight` integer NOT NULL,
	`start_date` text,
	`target_date` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`verified_at` text,
	`verified_by_user_id` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`verified_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "milestone_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "milestone_criteria_check" CHECK("criteria" IS NULL OR length("criteria") <= 4000),
	CONSTRAINT "milestone_weight_check" CHECK(typeof("weight") = 'integer' AND "weight" >= 1),
	CONSTRAINT "milestone_start_date_check" CHECK(date("start_date") IS "start_date"),
	CONSTRAINT "milestone_target_date_check" CHECK(date("target_date") IS "target_date"),
	CONSTRAINT "milestone_date_order_check" CHECK("start_date" IS NULL OR "target_date" IS NULL OR "start_date" <= "target_date"),
	CONSTRAINT "milestone_status_check" CHECK("status" IN ('active', 'verified', 'excluded')),
	CONSTRAINT "milestone_verification_check" CHECK(("status" = 'verified') = ("verified_at" IS NOT NULL) AND ("verified_at" IS NULL) = ("verified_by_user_id" IS NULL)),
	CONSTRAINT "milestone_version_check" CHECK("version" >= 1),
	CONSTRAINT "milestone_verified_at_check" CHECK("verified_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "verified_at")),
	CONSTRAINT "milestone_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "milestone_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `milestone_project_id_status_target_date_idx` ON `milestone` (`project_id`,`status`,`target_date`);--> statement-breakpoint
CREATE INDEX `milestone_last_mutation_id_idx` ON `milestone` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `milestone_task` (
	`task_id` text PRIMARY KEY NOT NULL,
	`milestone_id` text NOT NULL,
	`required` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`milestone_id`) REFERENCES `milestone`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "milestone_task_required_check" CHECK("required" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `milestone_task_milestone_id_idx` ON `milestone_task` (`milestone_id`);--> statement-breakpoint
CREATE TABLE `outbox_dispatch_receipt` (
	`id` text PRIMARY KEY NOT NULL,
	`outbox_event_id` text NOT NULL,
	`consumer_name` text NOT NULL,
	`outcome` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`outbox_event_id`) REFERENCES `outbox_event`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "outbox_dispatch_receipt_consumer_name_check" CHECK("consumer_name" IN ('in_app')),
	CONSTRAINT "outbox_dispatch_receipt_outcome_check" CHECK("outcome" IN ('dispatched', 'skipped_unauthorized')),
	CONSTRAINT "outbox_dispatch_receipt_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_dispatch_receipt_outbox_event_id_consumer_name_uq` ON `outbox_dispatch_receipt` (`outbox_event_id`,`consumer_name`);--> statement-breakpoint
CREATE TABLE `project_baseline` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`baseline_version` integer NOT NULL,
	`reason` text,
	`created_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_baseline_baseline_version_check" CHECK("baseline_version" >= 1),
	CONSTRAINT "project_baseline_reason_check" CHECK("reason" IS NULL OR length("reason") BETWEEN 1 AND 1000),
	CONSTRAINT "project_baseline_revision_reason_check" CHECK(("baseline_version" > 1) = ("reason" IS NOT NULL)),
	CONSTRAINT "project_baseline_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_baseline_project_id_baseline_version_uq` ON `project_baseline` (`project_id`,`baseline_version`);--> statement-breakpoint
CREATE TABLE `project_baseline_milestone` (
	`project_baseline_id` text NOT NULL,
	`milestone_id` text NOT NULL,
	`weight` integer NOT NULL,
	PRIMARY KEY(`project_baseline_id`, `milestone_id`),
	FOREIGN KEY (`project_baseline_id`) REFERENCES `project_baseline`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`milestone_id`) REFERENCES `milestone`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_baseline_milestone_weight_check" CHECK(typeof("weight") = 'integer' AND "weight" >= 1)
);
--> statement-breakpoint
CREATE INDEX `project_baseline_milestone_milestone_id_idx` ON `project_baseline_milestone` (`milestone_id`);--> statement-breakpoint
CREATE TABLE `project_health_override` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`health` text NOT NULL,
	`reason` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`actor_role` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_health_override_health_check" CHECK("health" IN ('on_track', 'at_risk', 'off_track')),
	CONSTRAINT "project_health_override_reason_check" CHECK(length("reason") BETWEEN 1 AND 1000),
	CONSTRAINT "project_health_override_actor_role_check" CHECK("actor_role" IN ('owner', 'director', 'cto')),
	CONSTRAINT "project_health_override_expiry_check" CHECK("expires_at" > "created_at"),
	CONSTRAINT "project_health_override_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at")),
	CONSTRAINT "project_health_override_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `project_health_override_project_id_created_at_idx` ON `project_health_override` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_lifecycle_event` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`from_lifecycle` text NOT NULL,
	`to_lifecycle` text NOT NULL,
	`reason` text,
	`next_review_date` text,
	`deliverables_accepted` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_lifecycle_event_from_lifecycle_check" CHECK("from_lifecycle" IN ('draft', 'active', 'on_hold', 'completed', 'canceled')),
	CONSTRAINT "project_lifecycle_event_to_lifecycle_check" CHECK("to_lifecycle" IN ('draft', 'active', 'on_hold', 'completed', 'canceled')),
	CONSTRAINT "project_lifecycle_event_change_check" CHECK("from_lifecycle" <> "to_lifecycle"),
	CONSTRAINT "project_lifecycle_event_reason_check" CHECK("reason" IS NULL OR length("reason") BETWEEN 1 AND 1000),
	CONSTRAINT "project_lifecycle_event_reason_required_check" CHECK("to_lifecycle" NOT IN ('on_hold', 'canceled') OR "reason" IS NOT NULL),
	CONSTRAINT "project_lifecycle_event_next_review_date_check" CHECK(date("next_review_date") IS "next_review_date"),
	CONSTRAINT "project_lifecycle_event_next_review_check" CHECK(("to_lifecycle" = 'on_hold') = ("next_review_date" IS NOT NULL)),
	CONSTRAINT "project_lifecycle_event_deliverables_accepted_check" CHECK("deliverables_accepted" IN (0, 1) AND ("deliverables_accepted" = 0 OR "to_lifecycle" = 'completed')),
	CONSTRAINT "project_lifecycle_event_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `project_lifecycle_event_project_id_created_at_idx` ON `project_lifecycle_event` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_period_kpi` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`target_value` real NOT NULL,
	`actual_value` real,
	`unit` text DEFAULT '' NOT NULL,
	`measurement_source` text DEFAULT '' NOT NULL,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_period_kpi_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "project_period_kpi_period_start_check" CHECK(date("period_start") IS "period_start"),
	CONSTRAINT "project_period_kpi_period_end_check" CHECK(date("period_end") IS "period_end"),
	CONSTRAINT "project_period_kpi_period_order_check" CHECK("period_start" IS NULL OR "period_end" IS NULL OR "period_start" <= "period_end"),
	CONSTRAINT "project_period_kpi_target_value_check" CHECK(typeof("target_value") IN ('integer', 'real')),
	CONSTRAINT "project_period_kpi_actual_value_check" CHECK("actual_value" IS NULL OR typeof("actual_value") IN ('integer', 'real')),
	CONSTRAINT "project_period_kpi_unit_check" CHECK("unit" IS NULL OR length("unit") <= 40),
	CONSTRAINT "project_period_kpi_measurement_source_check" CHECK("measurement_source" IS NULL OR length("measurement_source") <= 200),
	CONSTRAINT "project_period_kpi_version_check" CHECK("version" >= 1),
	CONSTRAINT "project_period_kpi_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "project_period_kpi_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `project_period_kpi_project_id_period_start_idx` ON `project_period_kpi` (`project_id`,`period_start`);--> statement-breakpoint
CREATE INDEX `project_period_kpi_last_mutation_id_idx` ON `project_period_kpi` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `task_dependency` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`predecessor_task_id` text NOT NULL,
	`successor_task_id` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`predecessor_task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`successor_task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_dependency_not_self_check" CHECK("predecessor_task_id" <> "successor_task_id"),
	CONSTRAINT "task_dependency_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_dependency_predecessor_successor_uq` ON `task_dependency` (`predecessor_task_id`,`successor_task_id`);--> statement-breakpoint
CREATE INDEX `task_dependency_successor_task_id_idx` ON `task_dependency` (`successor_task_id`);--> statement-breakpoint
CREATE INDEX `task_dependency_project_id_idx` ON `task_dependency` (`project_id`);--> statement-breakpoint
-- Leaf rebuild: nothing references `notification`; every 0005 row and index is kept.
CREATE TABLE `__new_notification` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`action_required` integer NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text,
	`blocker_id` text,
	`comment_id` text,
	`project_update_id` text,
	`handover_id` text,
	`actor_user_id` text,
	`source_version` integer,
	`dedup_key` text NOT NULL,
	`read_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`recipient_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`blocker_id`) REFERENCES `blocker`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`comment_id`) REFERENCES `comment`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_update_id`) REFERENCES `project_update`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`handover_id`) REFERENCES `handover`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "notification_kind_check" CHECK("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'handover_offered', 'handover_changes_requested', 'handover_escalated', 'comment_assigned', 'mentioned', 'task_accepted', 'task_reopened', 'handover_acknowledged')),
	CONSTRAINT "notification_action_required_check" CHECK("action_required" = ("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'handover_offered', 'handover_changes_requested', 'handover_escalated', 'comment_assigned'))),
	CONSTRAINT "notification_actor_check" CHECK("actor_user_id" IS NOT NULL OR "kind" = 'handover_escalated'),
	CONSTRAINT "notification_not_actor_check" CHECK("actor_user_id" IS NULL OR "recipient_user_id" <> "actor_user_id"),
	CONSTRAINT "notification_handover_check" CHECK(("kind" IN ('handover_offered', 'handover_changes_requested', 'handover_escalated', 'handover_acknowledged')) = ("handover_id" IS NOT NULL)),
	CONSTRAINT "notification_source_version_check" CHECK("source_version" IS NULL OR "source_version" >= 1),
	CONSTRAINT "notification_dedup_key_check" CHECK(length("dedup_key") >= 1),
	CONSTRAINT "notification_read_at_check" CHECK("read_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "read_at")),
	CONSTRAINT "notification_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_notification`(rowid, "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "blocker_id", "comment_id", "project_update_id", "actor_user_id", "source_version", "dedup_key", "read_at", "created_at") SELECT rowid, "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "blocker_id", "comment_id", "project_update_id", "actor_user_id", "source_version", "dedup_key", "read_at", "created_at" FROM `notification`;--> statement-breakpoint
DROP TABLE `notification`;--> statement-breakpoint
ALTER TABLE `__new_notification` RENAME TO `notification`;--> statement-breakpoint
CREATE UNIQUE INDEX `notification_recipient_user_id_dedup_key_uq` ON `notification` (`recipient_user_id`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_read_at_created_at_idx` ON `notification` (`recipient_user_id`,`read_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_created_at_id_idx` ON `notification` (`recipient_user_id`,`created_at`,`id`);--> statement-breakpoint
-- Leaf rebuild: nothing references `task_activity`; every 0005 row and index is kept.
CREATE TABLE `__new_task_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`from_status` text,
	`to_status` text,
	`reason` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_activity_kind_check" CHECK("kind" IN ('created', 'updated', 'assigned', 'status_changed', 'checklist_changed', 'evidence_added', 'evidence_withdrawn', 'blocker_raised', 'blocker_updated', 'blocker_resolved', 'dependency_added', 'dependency_removed', 'dependency_override', 'dependency_invalidated')),
	CONSTRAINT "task_activity_from_status_check" CHECK("from_status" IS NULL OR "from_status" IN ('backlog', 'ready', 'in_progress', 'in_review', 'done', 'canceled')),
	CONSTRAINT "task_activity_to_status_check" CHECK("to_status" IS NULL OR "to_status" IN ('backlog', 'ready', 'in_progress', 'in_review', 'done', 'canceled')),
	CONSTRAINT "task_activity_reason_check" CHECK("reason" IS NULL OR length("reason") <= 1000),
	CONSTRAINT "task_activity_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_task_activity`(rowid, "id", "task_id", "project_id", "actor_user_id", "kind", "from_status", "to_status", "reason", "created_at") SELECT rowid, "id", "task_id", "project_id", "actor_user_id", "kind", "from_status", "to_status", "reason", "created_at" FROM `task_activity`;--> statement-breakpoint
DROP TABLE `task_activity`;--> statement-breakpoint
ALTER TABLE `__new_task_activity` RENAME TO `task_activity`;--> statement-breakpoint
CREATE INDEX `task_activity_task_id_created_at_idx` ON `task_activity` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_activity_project_id_created_at_idx` ON `task_activity` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_activity_actor_user_id_created_at_idx` ON `task_activity` (`actor_user_id`,`created_at`);--> statement-breakpoint
-- Parent tables: ADD COLUMN only, never a rebuild.
ALTER TABLE `project` ADD `update_cadence_days` integer DEFAULT 7 NOT NULL CONSTRAINT "project_update_cadence_days_check" CHECK("update_cadence_days" >= 1);--> statement-breakpoint
ALTER TABLE `project` ADD `on_hold_review_date` text CONSTRAINT "project_on_hold_review_date_check" CHECK(date("on_hold_review_date") IS "on_hold_review_date");--> statement-breakpoint
ALTER TABLE `project_update` ADD `summary_normalized` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- lazy: SQLite lower() folds ASCII only and applies no NFKC, so a backfilled non-ASCII
-- summary matches normalizeName() queries after its next edit rewrites the key.
UPDATE `project_update` SET `summary_normalized` = lower(trim(`summary`));