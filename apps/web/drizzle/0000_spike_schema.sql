CREATE TABLE `audit_event` (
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
	FOREIGN KEY (`actor_id`) REFERENCES `spike_actor`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "audit_event_transport_check" CHECK("transport" IN ('web', 'cli', 'mcp', 'github')),
	CONSTRAINT "audit_event_occurred_at_check" CHECK("occurred_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "occurred_at"))
);
--> statement-breakpoint
CREATE INDEX `audit_event_resource_idx` ON `audit_event` (`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `audit_event_mutation_id_idx` ON `audit_event` (`mutation_id`);--> statement-breakpoint
CREATE TABLE `mutation_receipt` (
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
	FOREIGN KEY (`actor_id`) REFERENCES `spike_actor`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mutation_receipt_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mutation_receipt_actor_idempotency_key_uq` ON `mutation_receipt` (`actor_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `mutation_receipt_mutation_id_uq` ON `mutation_receipt` (`mutation_id`);--> statement-breakpoint
CREATE INDEX `mutation_receipt_created_at_idx` ON `mutation_receipt` (`created_at`);--> statement-breakpoint
CREATE TABLE `outbox_event` (
	`id` text PRIMARY KEY NOT NULL,
	`mutation_id` text NOT NULL,
	`event_type` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`resource_version` integer NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`dispatched_at` text,
	CONSTRAINT "outbox_event_status_check" CHECK("status" IN ('pending', 'dispatched', 'failed')),
	CONSTRAINT "outbox_event_attempt_count_check" CHECK("attempt_count" >= 0),
	CONSTRAINT "outbox_event_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "outbox_event_dispatched_at_check" CHECK("dispatched_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "dispatched_at"))
);
--> statement-breakpoint
CREATE INDEX `outbox_event_status_created_at_idx` ON `outbox_event` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `outbox_event_mutation_id_idx` ON `outbox_event` (`mutation_id`);--> statement-breakpoint
CREATE TABLE `spike_actor` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	CONSTRAINT "spike_actor_status_check" CHECK("status" IN ('active', 'suspended', 'removed')),
	CONSTRAINT "spike_actor_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "spike_actor_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE TABLE `spike_task` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	CONSTRAINT "spike_task_version_check" CHECK("version" >= 1),
	CONSTRAINT "spike_task_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "spike_task_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `spike_task_last_mutation_id_idx` ON `spike_task` (`last_mutation_id`);