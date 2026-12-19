-- TASK-033 D1-safe rebuild (Lane 1): drizzle-kit 0.31.11 emitted PRAGMA foreign_keys=OFF/ON,
-- a no-op inside the D1 migration transaction, dropped spike_actor before its audit_event and
-- mutation_receipt children were rebuilt, and copied the new member columns from the old table.
-- Edits: one PRAGMA defer_foreign_keys = on (never switched off, so COMMIT still checks every
-- deferred foreign key), the member copy lists only existing columns, the spike tables drop last.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `project` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`brief` text DEFAULT '' NOT NULL,
	`owner_user_id` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`needs_owner` integer DEFAULT false NOT NULL,
	`lifecycle` text DEFAULT 'draft' NOT NULL,
	`reporting_mode` text DEFAULT 'finite' NOT NULL,
	`publication_cadence_days` integer DEFAULT 7 NOT NULL,
	`requires_owner_approval` integer DEFAULT false NOT NULL,
	`start_date` text,
	`target_date` text,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_needs_owner_check" CHECK("needs_owner" IN (0, 1)),
	CONSTRAINT "project_lifecycle_check" CHECK("lifecycle" IN ('draft', 'active', 'on_hold', 'completed', 'canceled')),
	CONSTRAINT "project_reporting_mode_check" CHECK("reporting_mode" IN ('finite', 'retainer')),
	CONSTRAINT "project_publication_cadence_days_check" CHECK("publication_cadence_days" >= 1),
	CONSTRAINT "project_requires_owner_approval_check" CHECK("requires_owner_approval" IN (0, 1)),
	CONSTRAINT "project_start_date_check" CHECK(date("start_date") IS "start_date"),
	CONSTRAINT "project_target_date_check" CHECK(date("target_date") IS "target_date"),
	CONSTRAINT "project_date_order_check" CHECK("start_date" IS NULL OR "target_date" IS NULL OR "start_date" <= "target_date"),
	CONSTRAINT "project_version_check" CHECK("version" >= 1),
	CONSTRAINT "project_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "project_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `project_name_normalized_idx` ON `project` (`name_normalized`);--> statement-breakpoint
CREATE INDEX `project_last_mutation_id_idx` ON `project` (`last_mutation_id`);--> statement-breakpoint
CREATE INDEX `project_updated_at_idx` ON `project` (`updated_at`);--> statement-breakpoint
CREATE TABLE `project_team` (
	`project_id` text NOT NULL,
	`team_id` text NOT NULL,
	PRIMARY KEY(`project_id`, `team_id`),
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `project_team_team_id_idx` ON `project_team` (`team_id`);--> statement-breakpoint
CREATE TABLE `team` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	CONSTRAINT "team_version_check" CHECK("version" >= 1),
	CONSTRAINT "team_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "team_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `team_name_normalized_uq` ON `team` (`name_normalized`);--> statement-breakpoint
CREATE INDEX `team_last_mutation_id_idx` ON `team` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `team_membership` (
	`team_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`team_id`, `user_id`),
	FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `team_membership_user_id_idx` ON `team_membership` (`user_id`);--> statement-breakpoint
CREATE TABLE `__new_audit_event` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`transport` text NOT NULL,
	`action` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`resource_version` integer NOT NULL,
	`mutation_id` text NOT NULL,
	`payload_json` text NOT NULL,
	`occurred_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "audit_event_transport_check" CHECK("transport" IN ('web', 'cli', 'mcp', 'github')),
	CONSTRAINT "audit_event_occurred_at_check" CHECK("occurred_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "occurred_at"))
);
--> statement-breakpoint
INSERT INTO `__new_audit_event`("id", "actor_id", "transport", "action", "resource_type", "resource_id", "resource_version", "mutation_id", "payload_json", "occurred_at") SELECT "id", "actor_id", "transport", "action", "resource_type", "resource_id", "resource_version", "mutation_id", "payload_json", "occurred_at" FROM `audit_event`;--> statement-breakpoint
DROP TABLE `audit_event`;--> statement-breakpoint
ALTER TABLE `__new_audit_event` RENAME TO `audit_event`;--> statement-breakpoint
CREATE INDEX `audit_event_resource_idx` ON `audit_event` (`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `audit_event_mutation_id_idx` ON `audit_event` (`mutation_id`);--> statement-breakpoint
CREATE TABLE `__new_mutation_receipt` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`operation` text NOT NULL,
	`payload_digest` text NOT NULL,
	`mutation_id` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`resource_version` integer NOT NULL,
	`result_json` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mutation_receipt_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_mutation_receipt`("id", "actor_id", "idempotency_key", "operation", "payload_digest", "mutation_id", "resource_type", "resource_id", "resource_version", "result_json", "created_at") SELECT "id", "actor_id", "idempotency_key", "operation", "payload_digest", "mutation_id", "resource_type", "resource_id", "resource_version", "result_json", "created_at" FROM `mutation_receipt`;--> statement-breakpoint
DROP TABLE `mutation_receipt`;--> statement-breakpoint
ALTER TABLE `__new_mutation_receipt` RENAME TO `mutation_receipt`;--> statement-breakpoint
CREATE UNIQUE INDEX `mutation_receipt_actor_idempotency_key_uq` ON `mutation_receipt` (`actor_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `mutation_receipt_mutation_id_uq` ON `mutation_receipt` (`mutation_id`);--> statement-breakpoint
CREATE INDEX `mutation_receipt_created_at_idx` ON `mutation_receipt` (`created_at`);--> statement-breakpoint
CREATE TABLE `__new_member` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "member_version_check" CHECK("version" >= 1),
	CONSTRAINT "member_role_check" CHECK("role" IN ('owner', 'director', 'cto', 'staff')),
	CONSTRAINT "member_status_check" CHECK("status" IN ('active', 'suspended', 'removed')),
	CONSTRAINT "member_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "member_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
INSERT INTO `__new_member`("id", "user_id", "role", "status", "created_at", "updated_at") SELECT "id", "user_id", "role", "status", "created_at", "updated_at" FROM `member`;--> statement-breakpoint
DROP TABLE `member`;--> statement-breakpoint
ALTER TABLE `__new_member` RENAME TO `member`;--> statement-breakpoint
CREATE UNIQUE INDEX `member_user_id_unique` ON `member` (`user_id`);--> statement-breakpoint
CREATE INDEX `member_role_idx` ON `member` (`role`);--> statement-breakpoint
DROP TABLE `spike_actor`;--> statement-breakpoint
DROP TABLE `spike_task`;--> statement-breakpoint
ALTER TABLE `file_object` ADD `last_mutation_id` text;--> statement-breakpoint
CREATE INDEX `file_object_last_mutation_id_idx` ON `file_object` (`last_mutation_id`);