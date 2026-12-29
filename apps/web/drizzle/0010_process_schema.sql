-- TASK-135 documents, workflows, clients and requests (AC-19, Register A of the Batch 06 queue),
-- hand-edited from drizzle-kit 0.31.11 output (Lane 1): nineteen new tables, `project.client_id`
-- through ALTER TABLE ... ADD COLUMN and one leaf rebuild. drizzle-kit emitted PRAGMA
-- foreign_keys=OFF/ON, a no-op inside the D1 migration transaction, and copied four columns the
-- old table does not have. Edits: one PRAGMA defer_foreign_keys = on (never switched off, so
-- COMMIT still checks every deferred foreign key); the `notification` copy keeps every `rowid` and
-- lists only the 0009 columns (the four new sources start NULL); the four modules of the batch are
-- inserted, switched off. No parent table is rebuilt and there is no virtual table (DEC-032 (6)).
-- A reference that must stay inside one document, template, run, request or project is one
-- composite key.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `client` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`contract_reference` text DEFAULT '' NOT NULL,
	`contract_start_on` text,
	`contract_end_on` text,
	`service_package` text DEFAULT '' NOT NULL,
	`scope_summary` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "client_name_normalized_check" CHECK(length("name_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "client_status_check" CHECK("status" IN ('active', 'archived')),
	CONSTRAINT "client_contract_reference_check" CHECK(length("contract_reference") BETWEEN 0 AND 120),
	CONSTRAINT "client_contract_start_on_check" CHECK(date("contract_start_on") IS "contract_start_on"),
	CONSTRAINT "client_contract_end_on_check" CHECK(date("contract_end_on") IS "contract_end_on"),
	CONSTRAINT "client_contract_date_order_check" CHECK("contract_start_on" IS NULL OR "contract_end_on" IS NULL OR "contract_start_on" <= "contract_end_on"),
	CONSTRAINT "client_service_package_check" CHECK(length("service_package") BETWEEN 0 AND 500),
	CONSTRAINT "client_scope_summary_check" CHECK(length("scope_summary") BETWEEN 0 AND 4000),
	CONSTRAINT "client_notes_check" CHECK(length("notes") BETWEEN 0 AND 4000),
	CONSTRAINT "client_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "client_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "client_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_name_normalized_active_uq` ON `client` (`name_normalized`) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX `client_status_name_normalized_id_idx` ON `client` (`status`,`name_normalized`,`id`);--> statement-breakpoint
CREATE INDEX `client_last_mutation_id_idx` ON `client` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `document` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_type` text NOT NULL,
	`project_id` text,
	`team_id` text,
	`parent_document_id` text,
	`title` text NOT NULL,
	`title_normalized` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`review_due_on` text,
	`current_revision` integer NOT NULL,
	`published_version` integer,
	`published_revision` integer,
	`archived_at` text,
	`archived_by_user_id` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`archived_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "document_scope_type_check" CHECK("scope_type" IN ('project', 'team', 'organization')),
	CONSTRAINT "document_scope_check" CHECK(("scope_type" = 'project') = ("project_id" IS NOT NULL) AND ("scope_type" = 'team') = ("team_id" IS NOT NULL)),
	CONSTRAINT "document_parent_not_self_check" CHECK("parent_document_id" IS NULL OR "parent_document_id" <> "id"),
	CONSTRAINT "document_title_check" CHECK(length("title") BETWEEN 1 AND 120),
	CONSTRAINT "document_title_normalized_check" CHECK(length("title_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "document_review_due_on_check" CHECK(date("review_due_on") IS "review_due_on"),
	CONSTRAINT "document_current_revision_check" CHECK(typeof("current_revision") = 'integer' AND "current_revision" >= 1),
	CONSTRAINT "document_published_check" CHECK(("published_version" IS NULL) = ("published_revision" IS NULL) AND ("published_version" IS NULL OR (typeof("published_version") = 'integer' AND "published_version" >= 1 AND typeof("published_revision") = 'integer' AND "published_revision" >= 1 AND "published_revision" <= "current_revision"))),
	CONSTRAINT "document_archive_check" CHECK(("archived_at" IS NULL) = ("archived_by_user_id" IS NULL)),
	CONSTRAINT "document_archived_at_check" CHECK("archived_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "archived_at")),
	CONSTRAINT "document_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "document_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "document_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `document_project_id_archived_at_title_normalized_idx` ON `document` (`project_id`,`archived_at`,`title_normalized`);--> statement-breakpoint
CREATE INDEX `document_team_id_archived_at_title_normalized_idx` ON `document` (`team_id`,`archived_at`,`title_normalized`);--> statement-breakpoint
CREATE INDEX `document_scope_type_archived_at_title_normalized_idx` ON `document` (`scope_type`,`archived_at`,`title_normalized`);--> statement-breakpoint
CREATE INDEX `document_parent_document_id_idx` ON `document` (`parent_document_id`);--> statement-breakpoint
CREATE INDEX `document_last_mutation_id_idx` ON `document` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `document_attachment` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`file_revision_id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`added_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`file_revision_id`) REFERENCES `file_revision`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "document_attachment_label_check" CHECK(length("label") BETWEEN 0 AND 120),
	CONSTRAINT "document_attachment_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_attachment_document_id_file_revision_id_uq` ON `document_attachment` (`document_id`,`file_revision_id`);--> statement-breakpoint
CREATE INDEX `document_attachment_file_revision_id_idx` ON `document_attachment` (`file_revision_id`);--> statement-breakpoint
CREATE TABLE `document_publication` (
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`revision` integer NOT NULL,
	`title` text NOT NULL,
	`title_normalized` text NOT NULL,
	`change_note` text,
	`search_text` text NOT NULL,
	`excerpt` text NOT NULL,
	`published_by_user_id` text NOT NULL,
	`published_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`document_id`, `version`),
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`published_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`,`revision`) REFERENCES `document_revision`(`document_id`,`revision`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "document_publication_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "document_publication_title_check" CHECK(length("title") BETWEEN 1 AND 120),
	CONSTRAINT "document_publication_title_normalized_check" CHECK(length("title_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "document_publication_change_note_check" CHECK(("version" = 1 OR "change_note" IS NOT NULL) AND ("change_note" IS NULL OR length("change_note") BETWEEN 1 AND 500)),
	CONSTRAINT "document_publication_search_text_check" CHECK(length("search_text") BETWEEN 0 AND 80000),
	CONSTRAINT "document_publication_excerpt_check" CHECK(length("excerpt") BETWEEN 0 AND 300),
	CONSTRAINT "document_publication_published_at_check" CHECK("published_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "published_at"))
);
--> statement-breakpoint
CREATE TABLE `document_revision` (
	`document_id` text NOT NULL,
	`revision` integer NOT NULL,
	`title` text NOT NULL,
	`body_markdown` text NOT NULL,
	`restored_from_version` integer,
	`created_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`document_id`, `revision`),
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "document_revision_revision_check" CHECK(typeof("revision") = 'integer' AND "revision" >= 1),
	CONSTRAINT "document_revision_title_check" CHECK(length("title") BETWEEN 1 AND 120),
	CONSTRAINT "document_revision_body_markdown_check" CHECK(length("body_markdown") BETWEEN 0 AND 50000),
	CONSTRAINT "document_revision_restored_from_version_check" CHECK("restored_from_version" IS NULL OR (typeof("restored_from_version") = 'integer' AND "restored_from_version" >= 1)),
	CONSTRAINT "document_revision_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE TABLE `document_task` (
	`document_id` text NOT NULL,
	`task_id` text NOT NULL,
	`added_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`document_id`, `task_id`),
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "document_task_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `document_task_task_id_idx` ON `document_task` (`task_id`);--> statement-breakpoint
CREATE TABLE `workspace_module` (
	`id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`updated_by_user_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`updated_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_module_id_check" CHECK(length("id") BETWEEN 1 AND 40 AND "id" NOT GLOB '*[^a-z_]*'),
	CONSTRAINT "workspace_module_enabled_check" CHECK("enabled" IN (0, 1)),
	CONSTRAINT "workspace_module_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "workspace_module_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "workspace_module_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `workspace_module_last_mutation_id_idx` ON `workspace_module` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `workflow` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_type` text NOT NULL,
	`project_id` text,
	`team_id` text,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`draft_steps_json` text DEFAULT '[]' NOT NULL,
	`draft_revision` integer DEFAULT 1 NOT NULL,
	`published_draft_revision` integer,
	`latest_version` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`archived_by_user_id` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`archived_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_scope_type_check" CHECK("scope_type" IN ('team', 'organization')),
	CONSTRAINT "workflow_scope_check" CHECK(("scope_type" = 'project') = ("project_id" IS NOT NULL) AND ("scope_type" = 'team') = ("team_id" IS NOT NULL)),
	CONSTRAINT "workflow_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "workflow_name_normalized_check" CHECK(length("name_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "workflow_description_check" CHECK(length("description") BETWEEN 0 AND 2000),
	CONSTRAINT "workflow_draft_steps_json_check" CHECK(length("draft_steps_json") BETWEEN 0 AND 700000 AND CASE WHEN json_valid("draft_steps_json") THEN json_type("draft_steps_json") = 'array' ELSE 0 END),
	CONSTRAINT "workflow_draft_revision_check" CHECK(typeof("draft_revision") = 'integer' AND "draft_revision" >= 1),
	CONSTRAINT "workflow_latest_version_check" CHECK(typeof("latest_version") = 'integer' AND "latest_version" >= 0),
	CONSTRAINT "workflow_published_draft_revision_check" CHECK(("latest_version" > 0) = ("published_draft_revision" IS NOT NULL) AND ("published_draft_revision" IS NULL OR (typeof("published_draft_revision") = 'integer' AND "published_draft_revision" >= 1 AND "published_draft_revision" <= "draft_revision"))),
	CONSTRAINT "workflow_archive_check" CHECK(("archived_at" IS NULL) = ("archived_by_user_id" IS NULL)),
	CONSTRAINT "workflow_archived_at_check" CHECK("archived_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "archived_at")),
	CONSTRAINT "workflow_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "workflow_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "workflow_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `workflow_team_id_archived_at_name_normalized_idx` ON `workflow` (`team_id`,`archived_at`,`name_normalized`);--> statement-breakpoint
CREATE INDEX `workflow_scope_type_archived_at_name_normalized_idx` ON `workflow` (`scope_type`,`archived_at`,`name_normalized`);--> statement-breakpoint
CREATE INDEX `workflow_last_mutation_id_idx` ON `workflow` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `workflow_run` (
	`id` text PRIMARY KEY NOT NULL,
	`state_version` integer DEFAULT 1 NOT NULL,
	`workflow_id` text NOT NULL,
	`pinned_version` integer NOT NULL,
	`scope_type` text NOT NULL,
	`project_id` text,
	`team_id` text,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`paused_at` text,
	`finished_at` text,
	`started_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`started_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workflow_id`,`pinned_version`) REFERENCES `workflow_version`(`workflow_id`,`version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_run_state_version_check" CHECK(typeof("state_version") = 'integer' AND "state_version" >= 1 AND "state_version" <= "version"),
	CONSTRAINT "workflow_run_scope_type_check" CHECK("scope_type" IN ('project', 'team', 'organization')),
	CONSTRAINT "workflow_run_scope_check" CHECK(("scope_type" = 'project') = ("project_id" IS NOT NULL) AND ("scope_type" = 'team') = ("team_id" IS NOT NULL)),
	CONSTRAINT "workflow_run_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "workflow_run_name_normalized_check" CHECK(length("name_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "workflow_run_status_check" CHECK("status" IN ('active', 'paused', 'completed', 'failed', 'canceled')),
	CONSTRAINT "workflow_run_paused_check" CHECK(("status" = 'paused') = ("paused_at" IS NOT NULL)),
	CONSTRAINT "workflow_run_finished_check" CHECK(("status" IN ('completed', 'canceled')) = ("finished_at" IS NOT NULL)),
	CONSTRAINT "workflow_run_paused_at_check" CHECK("paused_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "paused_at")),
	CONSTRAINT "workflow_run_finished_at_check" CHECK("finished_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "finished_at")),
	CONSTRAINT "workflow_run_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "workflow_run_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "workflow_run_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `workflow_run_project_id_status_updated_at_id_idx` ON `workflow_run` (`project_id`,`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_run_team_id_status_updated_at_id_idx` ON `workflow_run` (`team_id`,`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_run_status_updated_at_id_idx` ON `workflow_run` (`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_run_scope_type_status_updated_at_id_idx` ON `workflow_run` (`scope_type`,`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_run_workflow_id_pinned_version_idx` ON `workflow_run` (`workflow_id`,`pinned_version`);--> statement-breakpoint
CREATE INDEX `workflow_run_last_mutation_id_idx` ON `workflow_run` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `workflow_run_event` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`run_step_id` text,
	`kind` text NOT NULL,
	`reason` text,
	`from_version` integer,
	`to_version` integer,
	`actor_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`run_id`,`run_step_id`) REFERENCES `workflow_run_step`(`run_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_run_event_kind_check" CHECK("kind" IN ('run_started', 'run_renamed', 'run_owner_changed', 'run_paused', 'run_resumed', 'run_canceled', 'run_migrated', 'step_checks_changed', 'step_evidence_added', 'step_evidence_withdrawn', 'step_completed', 'step_submitted', 'step_approved', 'step_returned', 'step_failed', 'step_retried', 'step_skipped', 'step_person_changed')),
	CONSTRAINT "workflow_run_event_step_check" CHECK(("kind" IN ('step_checks_changed', 'step_evidence_added', 'step_evidence_withdrawn', 'step_completed', 'step_submitted', 'step_approved', 'step_returned', 'step_failed', 'step_retried', 'step_skipped', 'step_person_changed')) = ("run_step_id" IS NOT NULL)),
	CONSTRAINT "workflow_run_event_reason_check" CHECK(("kind" IN ('run_paused', 'run_canceled', 'run_migrated', 'step_returned', 'step_failed', 'step_skipped')) = ("reason" IS NOT NULL) AND ("reason" IS NULL OR length("reason") BETWEEN 1 AND 500)),
	CONSTRAINT "workflow_run_event_versions_check" CHECK(("kind" = 'run_migrated') = ("from_version" IS NOT NULL) AND ("from_version" IS NULL) = ("to_version" IS NULL) AND ("from_version" IS NULL OR (typeof("from_version") = 'integer' AND "from_version" >= 1 AND typeof("to_version") = 'integer' AND "to_version" >= 1 AND "to_version" > "from_version"))),
	CONSTRAINT "workflow_run_event_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `workflow_run_event_run_id_created_at_id_idx` ON `workflow_run_event` (`run_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `workflow_run_step` (
	`id` text PRIMARY KEY NOT NULL,
	`state_version` integer DEFAULT 1 NOT NULL,
	`run_id` text NOT NULL,
	`version_step_id` text NOT NULL,
	`step_key` text NOT NULL,
	`position` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempt` integer DEFAULT 1 NOT NULL,
	`assignee_user_id` text NOT NULL,
	`activated_at` text,
	`due_on` text,
	`submitted_at` text,
	`submitted_by_user_id` text,
	`finished_at` text,
	`finished_by_user_id` text,
	`approved_by_user_id` text,
	`skip_reason` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignee_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`submitted_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`finished_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_step_id`,`step_key`) REFERENCES `workflow_version_step`(`id`,`step_key`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_run_step_state_version_check" CHECK(typeof("state_version") = 'integer' AND "state_version" >= 1 AND "state_version" <= "version"),
	CONSTRAINT "workflow_run_step_position_check" CHECK(typeof("position") = 'integer' AND "position" BETWEEN 1 AND 30),
	CONSTRAINT "workflow_run_step_status_check" CHECK("status" IN ('pending', 'active', 'in_review', 'completed', 'skipped', 'failed', 'superseded')),
	CONSTRAINT "workflow_run_step_attempt_check" CHECK(typeof("attempt") = 'integer' AND "attempt" >= 1),
	CONSTRAINT "workflow_run_step_submitted_check" CHECK(("submitted_at" IS NULL) = ("submitted_by_user_id" IS NULL)),
	CONSTRAINT "workflow_run_step_finished_check" CHECK(("finished_at" IS NULL) = ("finished_by_user_id" IS NULL)),
	CONSTRAINT "workflow_run_step_skip_reason_check" CHECK(("status" = 'skipped') = ("skip_reason" IS NOT NULL) AND ("skip_reason" IS NULL OR length("skip_reason") BETWEEN 1 AND 500)),
	CONSTRAINT "workflow_run_step_due_on_check" CHECK(date("due_on") IS "due_on"),
	CONSTRAINT "workflow_run_step_activated_at_check" CHECK("activated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "activated_at")),
	CONSTRAINT "workflow_run_step_submitted_at_check" CHECK("submitted_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "submitted_at")),
	CONSTRAINT "workflow_run_step_finished_at_check" CHECK("finished_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "finished_at")),
	CONSTRAINT "workflow_run_step_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "workflow_run_step_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "workflow_run_step_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_run_step_run_id_id_uq` ON `workflow_run_step` (`run_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_run_step_run_id_step_key_uq` ON `workflow_run_step` (`run_id`,`step_key`) WHERE "status" <> 'superseded';--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_run_step_run_id_current_uq` ON `workflow_run_step` (`run_id`) WHERE "status" IN ('active', 'in_review', 'failed');--> statement-breakpoint
CREATE INDEX `workflow_run_step_assignee_user_id_status_idx` ON `workflow_run_step` (`assignee_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `workflow_run_step_last_mutation_id_idx` ON `workflow_run_step` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `workflow_run_step_check` (
	`run_step_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`item_key` text NOT NULL,
	`checked_by_user_id` text NOT NULL,
	`checked_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`run_step_id`, `attempt`, `item_key`),
	FOREIGN KEY (`run_step_id`) REFERENCES `workflow_run_step`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`checked_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_run_step_check_attempt_check" CHECK(typeof("attempt") = 'integer' AND "attempt" >= 1),
	CONSTRAINT "workflow_run_step_check_item_key_check" CHECK(length("item_key") BETWEEN 1 AND 64),
	CONSTRAINT "workflow_run_step_check_checked_at_check" CHECK("checked_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "checked_at"))
);
--> statement-breakpoint
CREATE TABLE `workflow_step_evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`run_step_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`kind` text NOT NULL,
	`file_revision_id` text,
	`url` text,
	`label` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`withdrawn_at` text,
	`withdrawn_by_user_id` text,
	`added_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`run_step_id`) REFERENCES `workflow_run_step`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`file_revision_id`) REFERENCES `file_revision`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`withdrawn_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_step_evidence_attempt_check" CHECK(typeof("attempt") = 'integer' AND "attempt" >= 1),
	CONSTRAINT "workflow_step_evidence_kind_check" CHECK("kind" IN ('file_revision', 'external_url')),
	CONSTRAINT "workflow_step_evidence_value_check" CHECK(("kind" = 'file_revision') = ("file_revision_id" IS NOT NULL) AND ("kind" = 'external_url') = ("url" IS NOT NULL)),
	CONSTRAINT "workflow_step_evidence_url_check" CHECK("url" IS NULL OR (length("url") BETWEEN 1 AND 2048 AND ("url" LIKE 'http://_%' OR "url" LIKE 'https://_%'))),
	CONSTRAINT "workflow_step_evidence_label_check" CHECK(length("label") BETWEEN 0 AND 200),
	CONSTRAINT "workflow_step_evidence_status_check" CHECK("status" IN ('active', 'withdrawn')),
	CONSTRAINT "workflow_step_evidence_withdrawn_check" CHECK(("status" = 'withdrawn') = ("withdrawn_at" IS NOT NULL) AND ("withdrawn_at" IS NULL) = ("withdrawn_by_user_id" IS NULL)),
	CONSTRAINT "workflow_step_evidence_withdrawn_at_check" CHECK("withdrawn_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "withdrawn_at")),
	CONSTRAINT "workflow_step_evidence_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "workflow_step_evidence_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "workflow_step_evidence_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `workflow_step_evidence_run_step_id_attempt_idx` ON `workflow_step_evidence` (`run_step_id`,`attempt`);--> statement-breakpoint
CREATE INDEX `workflow_step_evidence_file_revision_id_idx` ON `workflow_step_evidence` (`file_revision_id`);--> statement-breakpoint
CREATE INDEX `workflow_step_evidence_last_mutation_id_idx` ON `workflow_step_evidence` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `workflow_version` (
	`workflow_id` text NOT NULL,
	`version` integer NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`change_note` text,
	`step_count` integer NOT NULL,
	`published_by_user_id` text NOT NULL,
	`published_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	PRIMARY KEY(`workflow_id`, `version`),
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`published_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_version_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "workflow_version_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "workflow_version_name_normalized_check" CHECK(length("name_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "workflow_version_description_check" CHECK(length("description") BETWEEN 0 AND 2000),
	CONSTRAINT "workflow_version_change_note_check" CHECK(("version" = 1 OR "change_note" IS NOT NULL) AND ("change_note" IS NULL OR length("change_note") BETWEEN 1 AND 500)),
	CONSTRAINT "workflow_version_step_count_check" CHECK(typeof("step_count") = 'integer' AND "step_count" BETWEEN 1 AND 30),
	CONSTRAINT "workflow_version_published_at_check" CHECK("published_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "published_at"))
);
--> statement-breakpoint
CREATE TABLE `workflow_version_step` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_id` text NOT NULL,
	`version` integer NOT NULL,
	`position` integer NOT NULL,
	`step_key` text NOT NULL,
	`title` text NOT NULL,
	`instructions` text NOT NULL,
	`expected_output` text DEFAULT '' NOT NULL,
	`evidence_rule` text NOT NULL,
	`checklist_json` text DEFAULT '[]' NOT NULL,
	`approver_roles_json` text DEFAULT '[]' NOT NULL,
	`due_in_days` integer,
	`doc_id` text,
	FOREIGN KEY (`doc_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workflow_id`,`version`) REFERENCES `workflow_version`(`workflow_id`,`version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workflow_version_step_position_check" CHECK(typeof("position") = 'integer' AND "position" BETWEEN 1 AND 30),
	CONSTRAINT "workflow_version_step_step_key_check" CHECK(length("step_key") BETWEEN 1 AND 64),
	CONSTRAINT "workflow_version_step_title_check" CHECK(length("title") BETWEEN 1 AND 120),
	CONSTRAINT "workflow_version_step_instructions_check" CHECK(length("instructions") BETWEEN 1 AND 5000),
	CONSTRAINT "workflow_version_step_expected_output_check" CHECK(length("expected_output") BETWEEN 0 AND 500),
	CONSTRAINT "workflow_version_step_evidence_rule_check" CHECK("evidence_rule" IN ('none', 'file', 'external_url', 'checklist', 'any')),
	CONSTRAINT "workflow_version_step_checklist_json_check" CHECK(CASE WHEN json_valid("checklist_json") THEN json_type("checklist_json") = 'array' AND json_array_length("checklist_json") <= 20 AND max(ifnull(length(json_extract("checklist_json", '$[0].label')), 0), ifnull(length(json_extract("checklist_json", '$[1].label')), 0), ifnull(length(json_extract("checklist_json", '$[2].label')), 0), ifnull(length(json_extract("checklist_json", '$[3].label')), 0), ifnull(length(json_extract("checklist_json", '$[4].label')), 0), ifnull(length(json_extract("checklist_json", '$[5].label')), 0), ifnull(length(json_extract("checklist_json", '$[6].label')), 0), ifnull(length(json_extract("checklist_json", '$[7].label')), 0), ifnull(length(json_extract("checklist_json", '$[8].label')), 0), ifnull(length(json_extract("checklist_json", '$[9].label')), 0), ifnull(length(json_extract("checklist_json", '$[10].label')), 0), ifnull(length(json_extract("checklist_json", '$[11].label')), 0), ifnull(length(json_extract("checklist_json", '$[12].label')), 0), ifnull(length(json_extract("checklist_json", '$[13].label')), 0), ifnull(length(json_extract("checklist_json", '$[14].label')), 0), ifnull(length(json_extract("checklist_json", '$[15].label')), 0), ifnull(length(json_extract("checklist_json", '$[16].label')), 0), ifnull(length(json_extract("checklist_json", '$[17].label')), 0), ifnull(length(json_extract("checklist_json", '$[18].label')), 0), ifnull(length(json_extract("checklist_json", '$[19].label')), 0)) <= 200 ELSE 0 END),
	CONSTRAINT "workflow_version_step_approver_roles_json_check" CHECK("approver_roles_json" IN ('[]', '["director"]', '["cto"]', '["director","cto"]', '["cto","director"]')),
	CONSTRAINT "workflow_version_step_due_in_days_check" CHECK("due_in_days" IS NULL OR (typeof("due_in_days") = 'integer' AND "due_in_days" BETWEEN 0 AND 365))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_version_step_workflow_id_version_position_uq` ON `workflow_version_step` (`workflow_id`,`version`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_version_step_workflow_id_version_step_key_uq` ON `workflow_version_step` (`workflow_id`,`version`,`step_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_version_step_id_step_key_uq` ON `workflow_version_step` (`id`,`step_key`);--> statement-breakpoint
CREATE INDEX `workflow_version_step_doc_id_idx` ON `workflow_version_step` (`doc_id`);--> statement-breakpoint
CREATE TABLE `client_contact` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`name` text NOT NULL,
	`role_title` text DEFAULT '' NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `client`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_contact_name_check" CHECK(length("name") BETWEEN 1 AND 120),
	CONSTRAINT "client_contact_role_title_check" CHECK(length("role_title") BETWEEN 0 AND 120),
	CONSTRAINT "client_contact_email_check" CHECK(length("email") BETWEEN 0 AND 254),
	CONSTRAINT "client_contact_phone_check" CHECK(length("phone") BETWEEN 0 AND 40),
	CONSTRAINT "client_contact_status_check" CHECK("status" IN ('active', 'removed')),
	CONSTRAINT "client_contact_removed_check" CHECK("status" <> 'removed' OR ("name" = 'Removed contact' AND "role_title" = '' AND "email" = '' AND "phone" = '')),
	CONSTRAINT "client_contact_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "client_contact_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "client_contact_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `client_contact_client_id_status_name_idx` ON `client_contact` (`client_id`,`status`,`name`);--> statement-breakpoint
CREATE INDEX `client_contact_last_mutation_id_idx` ON `client_contact` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `intake_item` (
	`id` text PRIMARY KEY NOT NULL,
	`state_version` integer DEFAULT 1 NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`title_normalized` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`source_ref` text,
	`project_id` text,
	`client_id` text,
	`status` text DEFAULT 'captured' NOT NULL,
	`task_id` text,
	`decision_reason` text,
	`decided_at` text,
	`decided_by_user_id` text,
	`captured_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`client_id`) REFERENCES `client`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`captured_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "intake_item_state_version_check" CHECK(typeof("state_version") = 'integer' AND "state_version" >= 1 AND "state_version" <= "version"),
	CONSTRAINT "intake_item_kind_check" CHECK("kind" IN ('request', 'idea')),
	CONSTRAINT "intake_item_title_check" CHECK(length("title") BETWEEN 1 AND 120),
	CONSTRAINT "intake_item_title_normalized_check" CHECK(length("title_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "intake_item_description_check" CHECK(length("description") BETWEEN 0 AND 4000),
	CONSTRAINT "intake_item_source_ref_check" CHECK("source_ref" IS NULL OR length("source_ref") BETWEEN 1 AND 500),
	CONSTRAINT "intake_item_status_check" CHECK("status" IN ('captured', 'triage', 'in_scope', 'out_of_scope', 'rejected')),
	CONSTRAINT "intake_item_project_check" CHECK("project_id" IS NOT NULL OR "status" NOT IN ('in_scope', 'out_of_scope')),
	CONSTRAINT "intake_item_task_check" CHECK(("status" = 'in_scope') = ("task_id" IS NOT NULL)),
	CONSTRAINT "intake_item_decision_reason_check" CHECK(("status" = 'rejected') = ("decision_reason" IS NOT NULL) AND ("decision_reason" IS NULL OR length("decision_reason") BETWEEN 1 AND 500)),
	CONSTRAINT "intake_item_decided_check" CHECK(("status" IN ('in_scope', 'rejected')) = ("decided_at" IS NOT NULL) AND ("decided_at" IS NULL) = ("decided_by_user_id" IS NULL)),
	CONSTRAINT "intake_item_decided_at_check" CHECK("decided_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "decided_at")),
	CONSTRAINT "intake_item_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "intake_item_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "intake_item_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `intake_item_id_project_id_uq` ON `intake_item` (`id`,`project_id`);--> statement-breakpoint
CREATE INDEX `intake_item_project_id_status_updated_at_id_idx` ON `intake_item` (`project_id`,`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `intake_item_captured_by_user_id_updated_at_id_idx` ON `intake_item` (`captured_by_user_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `intake_item_status_updated_at_id_idx` ON `intake_item` (`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `intake_item_client_id_idx` ON `intake_item` (`client_id`);--> statement-breakpoint
CREATE INDEX `intake_item_task_id_idx` ON `intake_item` (`task_id`);--> statement-breakpoint
CREATE INDEX `intake_item_last_mutation_id_idx` ON `intake_item` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `saved_view` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`surface` text NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`filters_json` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "saved_view_surface_check" CHECK("surface" IN ('projects', 'requests', 'workflow_runs')),
	CONSTRAINT "saved_view_name_check" CHECK(length("name") BETWEEN 1 AND 80),
	CONSTRAINT "saved_view_name_normalized_check" CHECK(length("name_normalized") BETWEEN 1 AND 480),
	CONSTRAINT "saved_view_filters_json_check" CHECK(length("filters_json") BETWEEN 0 AND 2000 AND CASE WHEN json_valid("filters_json") THEN json_type("filters_json") = 'object' ELSE 0 END),
	CONSTRAINT "saved_view_status_check" CHECK("status" IN ('active', 'deleted')),
	CONSTRAINT "saved_view_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "saved_view_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "saved_view_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `saved_view_user_id_surface_name_normalized_active_uq` ON `saved_view` (`user_id`,`surface`,`name_normalized`) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX `saved_view_last_mutation_id_idx` ON `saved_view` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `scope_change` (
	`id` text PRIMARY KEY NOT NULL,
	`intake_item_id` text NOT NULL,
	`project_id` text NOT NULL,
	`status` text DEFAULT 'proposed' NOT NULL,
	`base_baseline_version` integer,
	`schedule_impact_days` integer NOT NULL,
	`cost_impact_idr` integer NOT NULL,
	`reason` text NOT NULL,
	`add_milestones_json` text DEFAULT '[]' NOT NULL,
	`exclude_milestone_ids_json` text DEFAULT '[]' NOT NULL,
	`proposed_by_user_id` text NOT NULL,
	`decided_at` text,
	`decided_by_user_id` text,
	`decided_reason` text,
	`approved_baseline_version` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`proposed_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`intake_item_id`,`project_id`) REFERENCES `intake_item`(`id`,`project_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`base_baseline_version`) REFERENCES `project_baseline`(`project_id`,`baseline_version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "scope_change_status_check" CHECK("status" IN ('proposed', 'approved', 'rejected')),
	CONSTRAINT "scope_change_base_baseline_version_check" CHECK("base_baseline_version" IS NULL OR (typeof("base_baseline_version") = 'integer' AND "base_baseline_version" >= 1)),
	CONSTRAINT "scope_change_schedule_impact_days_check" CHECK(typeof("schedule_impact_days") = 'integer' AND "schedule_impact_days" BETWEEN -3650 AND 3650),
	CONSTRAINT "scope_change_cost_impact_idr_check" CHECK(typeof("cost_impact_idr") = 'integer' AND "cost_impact_idr" BETWEEN -9007199254740991 AND 9007199254740991),
	CONSTRAINT "scope_change_reason_check" CHECK(length("reason") BETWEEN 1 AND 500),
	CONSTRAINT "scope_change_add_milestones_json_check" CHECK(CASE WHEN json_valid("add_milestones_json") THEN json_type("add_milestones_json") = 'array' AND json_array_length("add_milestones_json") <= 20 ELSE 0 END),
	CONSTRAINT "scope_change_exclude_milestone_ids_json_check" CHECK(CASE WHEN json_valid("exclude_milestone_ids_json") THEN json_type("exclude_milestone_ids_json") = 'array' ELSE 0 END),
	CONSTRAINT "scope_change_decided_check" CHECK(("status" <> 'proposed') = ("decided_at" IS NOT NULL) AND ("decided_at" IS NULL) = ("decided_by_user_id" IS NULL)),
	CONSTRAINT "scope_change_decided_reason_check" CHECK(("status" = 'rejected') = ("decided_reason" IS NOT NULL) AND ("decided_reason" IS NULL OR length("decided_reason") BETWEEN 1 AND 500)),
	CONSTRAINT "scope_change_approved_baseline_version_check" CHECK("approved_baseline_version" IS CASE WHEN "status" = 'approved' THEN "base_baseline_version" + 1 END),
	CONSTRAINT "scope_change_decided_at_check" CHECK("decided_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "decided_at")),
	CONSTRAINT "scope_change_version_check" CHECK(typeof("version") = 'integer' AND "version" >= 1),
	CONSTRAINT "scope_change_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "scope_change_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scope_change_intake_item_id_id_uq` ON `scope_change` (`intake_item_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `scope_change_intake_item_id_open_uq` ON `scope_change` (`intake_item_id`) WHERE "status" IN ('proposed', 'approved');--> statement-breakpoint
CREATE INDEX `scope_change_project_id_status_created_at_id_idx` ON `scope_change` (`project_id`,`status`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `scope_change_last_mutation_id_idx` ON `scope_change` (`last_mutation_id`);--> statement-breakpoint
-- Leaf rebuild: nothing references `notification`; every 0009 row, rowid and index is kept.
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
	`workflow_run_id` text,
	`workflow_run_step_id` text,
	`intake_item_id` text,
	`scope_change_id` text,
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
	FOREIGN KEY (`workflow_run_id`) REFERENCES `workflow_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`intake_item_id`) REFERENCES `intake_item`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`conversation_id`,`message_id`) REFERENCES `message`(`conversation_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workflow_run_id`,`workflow_run_step_id`) REFERENCES `workflow_run_step`(`run_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`intake_item_id`,`scope_change_id`) REFERENCES `scope_change`(`intake_item_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "notification_kind_check" CHECK("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'handover_offered', 'handover_changes_requested', 'handover_escalated', 'comment_assigned', 'workflow_step_assigned', 'workflow_step_review_requested', 'workflow_step_returned', 'workflow_run_failed', 'request_triage_requested', 'scope_change_decision_requested', 'mentioned', 'task_accepted', 'task_reopened', 'handover_acknowledged', 'message_mentioned', 'message_replied', 'request_decided', 'scope_change_decided')),
	CONSTRAINT "notification_action_required_check" CHECK("action_required" = ("kind" IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned', 'handover_offered', 'handover_changes_requested', 'handover_escalated', 'comment_assigned', 'workflow_step_assigned', 'workflow_step_review_requested', 'workflow_step_returned', 'workflow_run_failed', 'request_triage_requested', 'scope_change_decision_requested'))),
	CONSTRAINT "notification_actor_check" CHECK("actor_user_id" IS NOT NULL OR "kind" = 'handover_escalated'),
	CONSTRAINT "notification_not_actor_check" CHECK("actor_user_id" IS NULL OR "recipient_user_id" <> "actor_user_id"),
	CONSTRAINT "notification_handover_check" CHECK(("kind" IN ('handover_offered', 'handover_changes_requested', 'handover_escalated', 'handover_acknowledged')) = ("handover_id" IS NOT NULL)),
	CONSTRAINT "notification_message_check" CHECK(("kind" IN ('message_mentioned', 'message_replied')) = ("message_id" IS NOT NULL) AND ("conversation_id" IS NULL) = ("message_id" IS NULL) AND ("project_id" IS NULL) = ("kind" IN ('message_mentioned', 'message_replied', 'workflow_step_assigned', 'workflow_step_review_requested', 'workflow_step_returned', 'workflow_run_failed', 'request_triage_requested', 'request_decided', 'scope_change_decision_requested', 'scope_change_decided'))),
	CONSTRAINT "notification_workflow_check" CHECK(("kind" IN ('workflow_step_assigned', 'workflow_step_review_requested', 'workflow_step_returned', 'workflow_run_failed')) = ("workflow_run_id" IS NOT NULL) AND ("kind" IN ('workflow_step_assigned', 'workflow_step_review_requested', 'workflow_step_returned')) = ("workflow_run_step_id" IS NOT NULL)),
	CONSTRAINT "notification_request_check" CHECK(("kind" IN ('request_triage_requested', 'request_decided', 'scope_change_decision_requested', 'scope_change_decided')) = ("intake_item_id" IS NOT NULL) AND ("kind" IN ('scope_change_decision_requested', 'scope_change_decided')) = ("scope_change_id" IS NOT NULL)),
	CONSTRAINT "notification_process_source_check" CHECK(("workflow_run_id" IS NULL AND "intake_item_id" IS NULL) OR ("task_id" IS NULL AND "blocker_id" IS NULL AND "comment_id" IS NULL AND "project_update_id" IS NULL)),
	CONSTRAINT "notification_source_version_check" CHECK("source_version" IS NULL OR "source_version" >= 1),
	CONSTRAINT "notification_dedup_key_check" CHECK(length("dedup_key") >= 1),
	CONSTRAINT "notification_read_at_check" CHECK("read_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "read_at")),
	CONSTRAINT "notification_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_notification`(rowid, "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "blocker_id", "comment_id", "project_update_id", "handover_id", "conversation_id", "message_id", "actor_user_id", "source_version", "dedup_key", "read_at", "created_at") SELECT rowid, "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "blocker_id", "comment_id", "project_update_id", "handover_id", "conversation_id", "message_id", "actor_user_id", "source_version", "dedup_key", "read_at", "created_at" FROM `notification`;--> statement-breakpoint
DROP TABLE `notification`;--> statement-breakpoint
ALTER TABLE `__new_notification` RENAME TO `notification`;--> statement-breakpoint
CREATE UNIQUE INDEX `notification_recipient_user_id_dedup_key_uq` ON `notification` (`recipient_user_id`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_read_at_created_at_idx` ON `notification` (`recipient_user_id`,`read_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_recipient_user_id_created_at_id_idx` ON `notification` (`recipient_user_id`,`created_at`,`id`);--> statement-breakpoint
-- `project` is a parent table and is never rebuilt.
ALTER TABLE `project` ADD `client_id` text REFERENCES `client`(`id`);--> statement-breakpoint
CREATE INDEX `project_client_id_idx` ON `project` (`client_id`);--> statement-breakpoint
-- Off until the `owner` switches one on; a later batch adds rows, not tables (DEC-042 (3)).
INSERT INTO `workspace_module` (`id`) VALUES ('knowledge'), ('workflows'), ('clients'), ('requests');
