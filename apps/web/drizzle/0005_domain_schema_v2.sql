CREATE TABLE `blocker` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`raised_by_user_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`impact` text NOT NULL,
	`next_action` text NOT NULL,
	`follow_up_date` text NOT NULL,
	`required` integer DEFAULT false NOT NULL,
	`critical` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`resolution_reason` text,
	`resolved_by_user_id` text,
	`resolved_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`raised_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "blocker_impact_check" CHECK(length("impact") BETWEEN 1 AND 1000),
	CONSTRAINT "blocker_next_action_check" CHECK(length("next_action") BETWEEN 1 AND 500),
	CONSTRAINT "blocker_follow_up_date_check" CHECK(date("follow_up_date") IS "follow_up_date"),
	CONSTRAINT "blocker_required_check" CHECK("required" IN (0, 1)),
	CONSTRAINT "blocker_critical_check" CHECK("critical" IN (0, 1)),
	CONSTRAINT "blocker_critical_required_check" CHECK("critical" = 0 OR "required" = 1),
	CONSTRAINT "blocker_status_check" CHECK("status" IN ('open', 'mitigating', 'resolved')),
	CONSTRAINT "blocker_resolution_check" CHECK(("status" = 'resolved') = ("resolution_reason" IS NOT NULL) AND ("status" = 'resolved') = ("resolved_by_user_id" IS NOT NULL) AND ("status" = 'resolved') = ("resolved_at" IS NOT NULL)),
	CONSTRAINT "blocker_resolution_reason_check" CHECK("resolution_reason" IS NULL OR length("resolution_reason") BETWEEN 1 AND 1000),
	CONSTRAINT "blocker_version_check" CHECK("version" >= 1),
	CONSTRAINT "blocker_resolved_at_check" CHECK("resolved_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "resolved_at")),
	CONSTRAINT "blocker_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "blocker_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `blocker_task_id_status_idx` ON `blocker` (`task_id`,`status`);--> statement-breakpoint
CREATE INDEX `blocker_project_id_status_idx` ON `blocker` (`project_id`,`status`);--> statement-breakpoint
CREATE INDEX `blocker_owner_user_id_status_idx` ON `blocker` (`owner_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `blocker_last_mutation_id_idx` ON `blocker` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `comment` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text,
	`project_update_id` text,
	`reply_to_comment_id` text,
	`author_user_id` text NOT NULL,
	`body` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_update_id`) REFERENCES `project_update`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reply_to_comment_id`) REFERENCES `comment`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "comment_parent_check" CHECK(("task_id" IS NULL) <> ("project_update_id" IS NULL)),
	CONSTRAINT "comment_reply_not_self_check" CHECK("reply_to_comment_id" IS NULL OR "reply_to_comment_id" <> "id"),
	CONSTRAINT "comment_body_check" CHECK(length("body") BETWEEN 1 AND 5000),
	CONSTRAINT "comment_version_check" CHECK("version" >= 1),
	CONSTRAINT "comment_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "comment_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `comment_task_id_created_at_idx` ON `comment` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comment_project_update_id_created_at_idx` ON `comment` (`project_update_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comment_reply_to_comment_id_idx` ON `comment` (`reply_to_comment_id`);--> statement-breakpoint
CREATE INDEX `comment_last_mutation_id_idx` ON `comment` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `comment_mention` (
	`comment_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`comment_id`, `user_id`),
	FOREIGN KEY (`comment_id`) REFERENCES `comment`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `comment_mention_user_id_idx` ON `comment_mention` (`user_id`);--> statement-breakpoint
CREATE TABLE `daily_checkin` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`wib_date` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "daily_checkin_wib_date_check" CHECK(date("wib_date") IS "wib_date"),
	CONSTRAINT "daily_checkin_note_check" CHECK("note" IS NULL OR length("note") <= 1000),
	CONSTRAINT "daily_checkin_version_check" CHECK("version" >= 1),
	CONSTRAINT "daily_checkin_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "daily_checkin_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_checkin_user_id_wib_date_uq` ON `daily_checkin` (`user_id`,`wib_date`);--> statement-breakpoint
CREATE INDEX `daily_checkin_last_mutation_id_idx` ON `daily_checkin` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `daily_checkin_task` (
	`daily_checkin_id` text NOT NULL,
	`task_id` text NOT NULL,
	`to_status` text NOT NULL,
	PRIMARY KEY(`daily_checkin_id`, `task_id`),
	FOREIGN KEY (`daily_checkin_id`) REFERENCES `daily_checkin`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "daily_checkin_task_to_status_check" CHECK("to_status" IN ('backlog', 'ready', 'in_progress', 'in_review', 'done', 'canceled'))
);
--> statement-breakpoint
CREATE INDEX `daily_checkin_task_task_id_idx` ON `daily_checkin_task` (`task_id`);--> statement-breakpoint
CREATE TABLE `notification` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`action_required` integer NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text,
	`blocker_id` text,
	`comment_id` text,
	`project_update_id` text,
	`actor_user_id` text NOT NULL,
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
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "notification_kind_check" CHECK("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'mentioned', 'task_accepted', 'task_reopened')),
	CONSTRAINT "notification_action_required_check" CHECK("action_required" = ("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned'))),
	CONSTRAINT "notification_not_actor_check" CHECK("recipient_user_id" <> "actor_user_id"),
	CONSTRAINT "notification_source_version_check" CHECK("source_version" IS NULL OR "source_version" >= 1),
	CONSTRAINT "notification_dedup_key_check" CHECK(length("dedup_key") >= 1),
	CONSTRAINT "notification_read_at_check" CHECK("read_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "read_at")),
	CONSTRAINT "notification_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_recipient_user_id_dedup_key_uq` ON `notification` (`recipient_user_id`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_read_at_created_at_idx` ON `notification` (`recipient_user_id`,`read_at`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_update` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`author_user_id` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`summary` text NOT NULL,
	`active_work` text DEFAULT '' NOT NULL,
	`next_steps` text DEFAULT '' NOT NULL,
	`posted_at` text,
	`amended_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_update_status_check" CHECK("status" IN ('draft', 'posted')),
	CONSTRAINT "project_update_period_start_check" CHECK(date("period_start") IS "period_start"),
	CONSTRAINT "project_update_period_end_check" CHECK(date("period_end") IS "period_end"),
	CONSTRAINT "project_update_period_order_check" CHECK("period_start" IS NULL OR "period_end" IS NULL OR "period_start" <= "period_end"),
	CONSTRAINT "project_update_summary_check" CHECK(length("summary") BETWEEN 1 AND 4000),
	CONSTRAINT "project_update_active_work_check" CHECK("active_work" IS NULL OR length("active_work") <= 4000),
	CONSTRAINT "project_update_next_steps_check" CHECK("next_steps" IS NULL OR length("next_steps") <= 4000),
	CONSTRAINT "project_update_posted_check" CHECK(("status" = 'posted') = ("posted_at" IS NOT NULL)),
	CONSTRAINT "project_update_amended_check" CHECK("amended_at" IS NULL OR "posted_at" IS NOT NULL),
	CONSTRAINT "project_update_version_check" CHECK("version" >= 1),
	CONSTRAINT "project_update_posted_at_check" CHECK("posted_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "posted_at")),
	CONSTRAINT "project_update_amended_at_check" CHECK("amended_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "amended_at")),
	CONSTRAINT "project_update_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "project_update_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `project_update_project_id_status_posted_at_idx` ON `project_update` (`project_id`,`status`,`posted_at`);--> statement-breakpoint
CREATE INDEX `project_update_author_user_id_status_idx` ON `project_update` (`author_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `project_update_last_mutation_id_idx` ON `project_update` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `project_update_revision` (
	`id` text PRIMARY KEY NOT NULL,
	`project_update_id` text NOT NULL,
	`revision_number` integer NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`summary` text NOT NULL,
	`active_work` text DEFAULT '' NOT NULL,
	`next_steps` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_update_id`) REFERENCES `project_update`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_update_revision_revision_number_check" CHECK("revision_number" >= 1),
	CONSTRAINT "project_update_revision_period_start_check" CHECK(date("period_start") IS "period_start"),
	CONSTRAINT "project_update_revision_period_end_check" CHECK(date("period_end") IS "period_end"),
	CONSTRAINT "project_update_revision_period_order_check" CHECK("period_start" IS NULL OR "period_end" IS NULL OR "period_start" <= "period_end"),
	CONSTRAINT "project_update_revision_summary_check" CHECK(length("summary") BETWEEN 1 AND 4000),
	CONSTRAINT "project_update_revision_active_work_check" CHECK("active_work" IS NULL OR length("active_work") <= 4000),
	CONSTRAINT "project_update_revision_next_steps_check" CHECK("next_steps" IS NULL OR length("next_steps") <= 4000),
	CONSTRAINT "project_update_revision_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_update_revision_update_number_uq` ON `project_update_revision` (`project_update_id`,`revision_number`);--> statement-breakpoint
CREATE TABLE `project_update_task` (
	`project_update_id` text NOT NULL,
	`task_id` text NOT NULL,
	PRIMARY KEY(`project_update_id`, `task_id`),
	FOREIGN KEY (`project_update_id`) REFERENCES `project_update`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `project_update_task_task_id_idx` ON `project_update_task` (`task_id`);--> statement-breakpoint
CREATE TABLE `task` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`title_normalized` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'backlog' NOT NULL,
	`priority` integer DEFAULT 2 NOT NULL,
	`assignee_user_id` text,
	`reviewer_user_id` text,
	`created_by_user_id` text NOT NULL,
	`start_date` text,
	`due_date` text,
	`status_changed_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignee_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewer_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_title_check" CHECK(length("title") BETWEEN 1 AND 200),
	CONSTRAINT "task_description_check" CHECK("description" IS NULL OR length("description") <= 10000),
	CONSTRAINT "task_status_check" CHECK("status" IN ('backlog', 'ready', 'in_progress', 'in_review', 'done', 'canceled')),
	CONSTRAINT "task_priority_check" CHECK("priority" IN (0, 1, 2, 3)),
	CONSTRAINT "task_reviewer_not_assignee_check" CHECK("reviewer_user_id" IS NULL OR "reviewer_user_id" IS NOT "assignee_user_id"),
	CONSTRAINT "task_start_date_check" CHECK(date("start_date") IS "start_date"),
	CONSTRAINT "task_due_date_check" CHECK(date("due_date") IS "due_date"),
	CONSTRAINT "task_date_order_check" CHECK("start_date" IS NULL OR "due_date" IS NULL OR "start_date" <= "due_date"),
	CONSTRAINT "task_version_check" CHECK("version" >= 1),
	CONSTRAINT "task_status_changed_at_check" CHECK("status_changed_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "status_changed_at")),
	CONSTRAINT "task_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "task_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `task_project_id_status_idx` ON `task` (`project_id`,`status`);--> statement-breakpoint
CREATE INDEX `task_assignee_user_id_status_idx` ON `task` (`assignee_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `task_reviewer_user_id_status_idx` ON `task` (`reviewer_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `task_due_date_idx` ON `task` (`due_date`);--> statement-breakpoint
CREATE INDEX `task_updated_at_idx` ON `task` (`updated_at`);--> statement-breakpoint
CREATE INDEX `task_last_mutation_id_idx` ON `task` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `task_activity` (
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
	CONSTRAINT "task_activity_kind_check" CHECK("kind" IN ('created', 'updated', 'assigned', 'status_changed', 'checklist_changed', 'evidence_added', 'evidence_withdrawn', 'blocker_raised', 'blocker_updated', 'blocker_resolved')),
	CONSTRAINT "task_activity_from_status_check" CHECK("from_status" IS NULL OR "from_status" IN ('backlog', 'ready', 'in_progress', 'in_review', 'done', 'canceled')),
	CONSTRAINT "task_activity_to_status_check" CHECK("to_status" IS NULL OR "to_status" IN ('backlog', 'ready', 'in_progress', 'in_review', 'done', 'canceled')),
	CONSTRAINT "task_activity_reason_check" CHECK("reason" IS NULL OR length("reason") <= 1000),
	CONSTRAINT "task_activity_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `task_activity_task_id_created_at_idx` ON `task_activity` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_activity_project_id_created_at_idx` ON `task_activity` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_activity_actor_user_id_created_at_idx` ON `task_activity` (`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `task_checklist_item` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`label` text NOT NULL,
	`required` integer DEFAULT false NOT NULL,
	`position` integer NOT NULL,
	`completed_at` text,
	`completed_by_user_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`completed_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_checklist_item_label_check" CHECK(length("label") BETWEEN 1 AND 200),
	CONSTRAINT "task_checklist_item_required_check" CHECK("required" IN (0, 1)),
	CONSTRAINT "task_checklist_item_position_check" CHECK("position" >= 0),
	CONSTRAINT "task_checklist_item_completion_check" CHECK(("completed_at" IS NULL) = ("completed_by_user_id" IS NULL)),
	CONSTRAINT "task_checklist_item_version_check" CHECK("version" >= 1),
	CONSTRAINT "task_checklist_item_completed_at_check" CHECK("completed_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "completed_at")),
	CONSTRAINT "task_checklist_item_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "task_checklist_item_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `task_checklist_item_task_id_position_idx` ON `task_checklist_item` (`task_id`,`position`);--> statement-breakpoint
CREATE INDEX `task_checklist_item_last_mutation_id_idx` ON `task_checklist_item` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `task_evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`kind` text NOT NULL,
	`file_revision_id` text,
	`url` text,
	`label` text DEFAULT '' NOT NULL,
	`added_by_user_id` text NOT NULL,
	`withdrawn_at` text,
	`withdrawn_by_user_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`file_revision_id`) REFERENCES `file_revision`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`withdrawn_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_evidence_kind_check" CHECK("kind" IN ('file_revision', 'external_url')),
	CONSTRAINT "task_evidence_kind_fields_check" CHECK(("kind" = 'file_revision' AND "file_revision_id" IS NOT NULL AND "url" IS NULL) OR ("kind" = 'external_url' AND "url" IS NOT NULL AND "file_revision_id" IS NULL)),
	CONSTRAINT "task_evidence_url_check" CHECK("url" IS NULL OR length("url") BETWEEN 1 AND 2048),
	CONSTRAINT "task_evidence_label_check" CHECK("label" IS NULL OR length("label") <= 200),
	CONSTRAINT "task_evidence_withdrawal_check" CHECK(("withdrawn_at" IS NULL) = ("withdrawn_by_user_id" IS NULL)),
	CONSTRAINT "task_evidence_version_check" CHECK("version" >= 1),
	CONSTRAINT "task_evidence_withdrawn_at_check" CHECK("withdrawn_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "withdrawn_at")),
	CONSTRAINT "task_evidence_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "task_evidence_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `task_evidence_task_id_idx` ON `task_evidence` (`task_id`);--> statement-breakpoint
CREATE INDEX `task_evidence_file_revision_id_idx` ON `task_evidence` (`file_revision_id`);--> statement-breakpoint
CREATE INDEX `task_evidence_last_mutation_id_idx` ON `task_evidence` (`last_mutation_id`);