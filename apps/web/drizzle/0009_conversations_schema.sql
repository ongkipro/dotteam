-- TASK-111 Hybrid Messages schema (AC-21), hand-edited from drizzle-kit 0.31.11 output (Lane 1):
-- eight new tables plus one leaf rebuild. drizzle-kit emitted PRAGMA foreign_keys=OFF/ON, a no-op
-- inside the D1 migration transaction, and copied two columns the old table does not have.
-- Edits: one PRAGMA defer_foreign_keys = on (never switched off, so COMMIT still checks every
-- deferred foreign key); the `notification` copy keeps every `rowid` and lists only the 0006
-- columns (`conversation_id` and `message_id` start NULL). No other table is altered or rebuilt,
-- and there is no virtual table (DEC-032 (6)). A reference to a message and its room is one
-- composite key to `message_conversation_id_id_uq`.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `conversation` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`team_id` text,
	`name` text,
	`name_normalized` text,
	`project_id` text,
	`dm_first_user_id` text,
	`dm_second_user_id` text,
	`archived_at` text,
	`archived_by_user_id` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`dm_first_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`dm_second_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`archived_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "conversation_kind_check" CHECK("kind" IN ('team', 'project', 'dm')),
	CONSTRAINT "conversation_team_scope_check" CHECK(("kind" = 'team') = ("team_id" IS NOT NULL) AND ("team_id" IS NULL) = ("name" IS NULL) AND ("team_id" IS NULL) = ("name_normalized" IS NULL)),
	CONSTRAINT "conversation_project_scope_check" CHECK(("kind" = 'project') = ("project_id" IS NOT NULL)),
	CONSTRAINT "conversation_dm_scope_check" CHECK(("kind" = 'dm') = ("dm_first_user_id" IS NOT NULL) AND ("dm_first_user_id" IS NULL) = ("dm_second_user_id" IS NULL)),
	CONSTRAINT "conversation_dm_order_check" CHECK("dm_first_user_id" IS NULL OR "dm_first_user_id" < "dm_second_user_id"),
	CONSTRAINT "conversation_name_check" CHECK("name" IS NULL OR length("name") BETWEEN 1 AND 120),
	CONSTRAINT "conversation_name_normalized_check" CHECK("name_normalized" IS NULL OR length("name_normalized") >= 1),
	CONSTRAINT "conversation_archive_check" CHECK(("archived_at" IS NULL) = ("archived_by_user_id" IS NULL) AND ("archived_at" IS NULL OR "kind" <> 'project')),
	CONSTRAINT "conversation_version_check" CHECK("version" >= 1),
	CONSTRAINT "conversation_archived_at_check" CHECK("archived_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "archived_at")),
	CONSTRAINT "conversation_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "conversation_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_team_id_name_normalized_uq` ON `conversation` (`team_id`,`name_normalized`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_project_id_uq` ON `conversation` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_dm_pair_uq` ON `conversation` (`dm_first_user_id`,`dm_second_user_id`);--> statement-breakpoint
CREATE INDEX `conversation_last_mutation_id_idx` ON `conversation` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `conversation_rate_limit` (
	`bucket_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`scope_id` text NOT NULL,
	`window_start` text NOT NULL,
	`request_count` integer NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`bucket_kind`, `actor_id`, `scope_id`, `window_start`),
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "conversation_rate_limit_bucket_kind_check" CHECK("bucket_kind" IN ('message_send', 'team_room_create')),
	CONSTRAINT "conversation_rate_limit_scope_id_check" CHECK(length("scope_id") >= 1),
	CONSTRAINT "conversation_rate_limit_request_count_check" CHECK(typeof("request_count") = 'integer' AND "request_count" >= 1),
	CONSTRAINT "conversation_rate_limit_window_check" CHECK("expires_at" > "window_start"),
	CONSTRAINT "conversation_rate_limit_window_start_check" CHECK("window_start" IS strftime('%Y-%m-%dT%H:%M:%SZ', "window_start")),
	CONSTRAINT "conversation_rate_limit_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at"))
);
--> statement-breakpoint
CREATE INDEX `conversation_rate_limit_expires_at_idx` ON `conversation_rate_limit` (`expires_at`);--> statement-breakpoint
CREATE TABLE `conversation_read_state` (
	`actor_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`last_read_sequence` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`actor_id`, `conversation_id`),
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversation`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "conversation_read_state_last_read_sequence_check" CHECK(typeof("last_read_sequence") = 'integer' AND "last_read_sequence" >= 1),
	CONSTRAINT "conversation_read_state_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "conversation_read_state_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE TABLE `message` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`root_message_id` text,
	`sender_user_id` text NOT NULL,
	`body` text NOT NULL,
	`body_normalized` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversation`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sender_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`conversation_id`,`root_message_id`) REFERENCES `message`(`conversation_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "message_sequence_check" CHECK(typeof("sequence") = 'integer' AND "sequence" >= 1),
	CONSTRAINT "message_root_not_self_check" CHECK("root_message_id" IS NULL OR "root_message_id" <> "id"),
	CONSTRAINT "message_body_check" CHECK(length("body") BETWEEN 1 AND 4000),
	CONSTRAINT "message_body_normalized_check" CHECK(length("body_normalized") >= 1),
	CONSTRAINT "message_version_check" CHECK("version" >= 1),
	CONSTRAINT "message_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "message_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_conversation_id_sequence_uq` ON `message` (`conversation_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_conversation_id_id_uq` ON `message` (`conversation_id`,`id`);--> statement-breakpoint
CREATE INDEX `message_conversation_id_root_message_id_sequence_idx` ON `message` (`conversation_id`,`root_message_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `message_last_mutation_id_idx` ON `message` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `message_mention` (
	`message_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`message_id`, `user_id`),
	FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `message_mention_user_id_idx` ON `message_mention` (`user_id`);--> statement-breakpoint
CREATE TABLE `message_save` (
	`actor_id` text NOT NULL,
	`message_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`actor_id`, `message_id`),
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "message_save_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `message_save_actor_id_created_at_message_id_idx` ON `message_save` (`actor_id`,`created_at`,`message_id`);--> statement-breakpoint
CREATE INDEX `message_save_message_id_idx` ON `message_save` (`message_id`);--> statement-breakpoint
CREATE TABLE `message_task_source` (
	`task_id` text NOT NULL,
	`message_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`task_id`, `message_id`),
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "message_task_source_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `message_task_source_message_id_idx` ON `message_task_source` (`message_id`);--> statement-breakpoint
CREATE TABLE `thread_subscription` (
	`actor_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`root_id` text NOT NULL,
	`choice` text,
	`last_read_sequence` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`actor_id`, `root_id`),
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`conversation_id`,`root_id`) REFERENCES `message`(`conversation_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "thread_subscription_choice_check" CHECK("choice" IS NULL OR "choice" IN ('follow', 'mute')),
	CONSTRAINT "thread_subscription_last_read_sequence_check" CHECK(typeof("last_read_sequence") = 'integer' AND "last_read_sequence" >= 0),
	CONSTRAINT "thread_subscription_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 0 AND ("choice" IS NULL) = ("version" = 0)),
	CONSTRAINT "thread_subscription_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "thread_subscription_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `thread_subscription_root_id_actor_id_idx` ON `thread_subscription` (`root_id`,`actor_id`);--> statement-breakpoint
-- Leaf rebuild: nothing references `notification`; every 0008 row, rowid and index is kept.
CREATE TABLE `__new_notification` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`action_required` integer NOT NULL,
	`project_id` text,
	`task_id` text,
	`blocker_id` text,
	`comment_id` text,
	`project_update_id` text,
	`handover_id` text,
	`conversation_id` text,
	`message_id` text,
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
	FOREIGN KEY (`conversation_id`,`message_id`) REFERENCES `message`(`conversation_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "notification_kind_check" CHECK("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'handover_offered', 'handover_changes_requested', 'handover_escalated', 'comment_assigned', 'mentioned', 'task_accepted', 'task_reopened', 'handover_acknowledged', 'message_mentioned', 'message_replied')),
	CONSTRAINT "notification_action_required_check" CHECK("action_required" = ("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'handover_offered', 'handover_changes_requested', 'handover_escalated', 'comment_assigned'))),
	CONSTRAINT "notification_actor_check" CHECK("actor_user_id" IS NOT NULL OR "kind" = 'handover_escalated'),
	CONSTRAINT "notification_not_actor_check" CHECK("actor_user_id" IS NULL OR "recipient_user_id" <> "actor_user_id"),
	CONSTRAINT "notification_handover_check" CHECK(("kind" IN ('handover_offered', 'handover_changes_requested', 'handover_escalated', 'handover_acknowledged')) = ("handover_id" IS NOT NULL)),
	CONSTRAINT "notification_message_check" CHECK(("kind" IN ('message_mentioned', 'message_replied')) = ("message_id" IS NOT NULL) AND ("conversation_id" IS NULL) = ("message_id" IS NULL) AND ("project_id" IS NULL) = ("message_id" IS NOT NULL)),
	CONSTRAINT "notification_source_version_check" CHECK("source_version" IS NULL OR "source_version" >= 1),
	CONSTRAINT "notification_dedup_key_check" CHECK(length("dedup_key") >= 1),
	CONSTRAINT "notification_read_at_check" CHECK("read_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "read_at")),
	CONSTRAINT "notification_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_notification`(rowid, "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "blocker_id", "comment_id", "project_update_id", "handover_id", "actor_user_id", "source_version", "dedup_key", "read_at", "created_at") SELECT rowid, "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "blocker_id", "comment_id", "project_update_id", "handover_id", "actor_user_id", "source_version", "dedup_key", "read_at", "created_at" FROM `notification`;--> statement-breakpoint
DROP TABLE `notification`;--> statement-breakpoint
ALTER TABLE `__new_notification` RENAME TO `notification`;--> statement-breakpoint
CREATE UNIQUE INDEX `notification_recipient_user_id_dedup_key_uq` ON `notification` (`recipient_user_id`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_read_at_created_at_idx` ON `notification` (`recipient_user_id`,`read_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_created_at_id_idx` ON `notification` (`recipient_user_id`,`created_at`,`id`);