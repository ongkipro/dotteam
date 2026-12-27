-- TASK-122 integrations schema (B05-L1-03): drizzle-kit 0.31.11 output with this comment added and
-- no other edit. Additive only: four new tables and their indexes, no existing table is altered or
-- rebuilt. `github_repo_mapping_active_repo_full_name_uq` is a partial unique index (one active
-- mapping per repository); the snapshot records its WHERE clause and
-- tests/integration/integrations-schema.test.ts pins it in `sqlite_master`. The unique
-- `task_evidence_provenance_replay_uq` outlives the 30-day purge of `integration_receipt`.
CREATE TABLE `github_repo_mapping` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`repo_full_name` text NOT NULL,
	`allowed_events_json` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`revoked_at` text,
	`revoked_by_user_id` text,
	`revoke_reason` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "github_repo_mapping_repo_full_name_lower_check" CHECK("repo_full_name" = lower("repo_full_name")),
	CONSTRAINT "github_repo_mapping_repo_full_name_check" CHECK(length("repo_full_name") BETWEEN 3 AND 140 AND "repo_full_name" NOT GLOB '*[^A-Za-z0-9._/-]*' AND "repo_full_name" GLOB '[A-Za-z0-9]*/?*' AND "repo_full_name" NOT GLOB '*/*/*' AND "repo_full_name" NOT GLOB '*/.' AND "repo_full_name" NOT GLOB '*/..'),
	CONSTRAINT "github_repo_mapping_allowed_events_json_check" CHECK(CASE WHEN length("allowed_events_json") <= 1024 AND json_valid("allowed_events_json") THEN json_type("allowed_events_json") = 'array' AND json_array_length("allowed_events_json") >= 1 ELSE 0 END),
	CONSTRAINT "github_repo_mapping_status_check" CHECK("status" IN ('active', 'revoked')),
	CONSTRAINT "github_repo_mapping_revocation_check" CHECK(("status" = 'revoked') = ("revoked_at" IS NOT NULL) AND ("revoked_at" IS NULL) = ("revoked_by_user_id" IS NULL)),
	CONSTRAINT "github_repo_mapping_revoke_reason_check" CHECK("revoke_reason" IS NULL OR ("status" = 'revoked' AND length("revoke_reason") BETWEEN 1 AND 400)),
	CONSTRAINT "github_repo_mapping_version_check" CHECK("version" >= 1),
	CONSTRAINT "github_repo_mapping_revoked_at_check" CHECK("revoked_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "revoked_at")),
	CONSTRAINT "github_repo_mapping_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "github_repo_mapping_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `github_repo_mapping_active_repo_full_name_uq` ON `github_repo_mapping` (`repo_full_name`) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX `github_repo_mapping_project_id_status_idx` ON `github_repo_mapping` (`project_id`,`status`);--> statement-breakpoint
CREATE INDEX `github_repo_mapping_last_mutation_id_idx` ON `github_repo_mapping` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `integration_receipt` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`delivery_id` text NOT NULL,
	`mapping_id` text NOT NULL,
	`event_type` text NOT NULL,
	`outcome` text NOT NULL,
	`attached_count` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`mapping_id`) REFERENCES `github_repo_mapping`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "integration_receipt_provider_check" CHECK("provider" IN ('github')),
	CONSTRAINT "integration_receipt_delivery_id_check" CHECK(length("delivery_id") BETWEEN 1 AND 128),
	CONSTRAINT "integration_receipt_event_type_check" CHECK(length("event_type") BETWEEN 1 AND 64 AND "event_type" NOT GLOB '*[^a-z0-9_]*'),
	CONSTRAINT "integration_receipt_outcome_check" CHECK("outcome" IN ('attached', 'duplicate', 'out_of_order', 'unmapped', 'ignored')),
	CONSTRAINT "integration_receipt_attached_count_check" CHECK("attached_count" BETWEEN 0 AND 5 AND ("outcome" = 'attached') = ("attached_count" > 0)),
	CONSTRAINT "integration_receipt_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `integration_receipt_provider_delivery_id_uq` ON `integration_receipt` (`provider`,`delivery_id`);--> statement-breakpoint
CREATE INDEX `integration_receipt_mapping_id_created_at_idx` ON `integration_receipt` (`mapping_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `integration_receipt_created_at_idx` ON `integration_receipt` (`created_at`);--> statement-breakpoint
CREATE TABLE `personal_access_token` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`token_prefix` text NOT NULL,
	`label` text NOT NULL,
	`user_id` text NOT NULL,
	`transport_scope` text NOT NULL,
	`scopes_json` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`expires_at` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text,
	`revoked_by_user_id` text,
	`revoke_reason` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "personal_access_token_token_hash_check" CHECK(length("token_hash") = 64 AND "token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "personal_access_token_token_prefix_check" CHECK(length("token_prefix") = 12 AND "token_prefix" GLOB 'dtp_*' AND "token_prefix" NOT GLOB '*[^A-Za-z0-9_-]*'),
	CONSTRAINT "personal_access_token_label_check" CHECK(length("label") BETWEEN 1 AND 80),
	CONSTRAINT "personal_access_token_transport_scope_check" CHECK("transport_scope" IN ('cli', 'mcp', 'both')),
	CONSTRAINT "personal_access_token_scopes_json_check" CHECK(CASE WHEN length("scopes_json") <= 1024 AND json_valid("scopes_json") THEN json_type("scopes_json") = 'array' AND json_array_length("scopes_json") >= 1 ELSE 0 END),
	CONSTRAINT "personal_access_token_status_check" CHECK("status" IN ('active', 'revoked')),
	CONSTRAINT "personal_access_token_revocation_check" CHECK(("status" = 'revoked') = ("revoked_at" IS NOT NULL) AND ("revoked_at" IS NULL) = ("revoked_by_user_id" IS NULL)),
	CONSTRAINT "personal_access_token_revoke_reason_check" CHECK("revoke_reason" IS NULL OR ("status" = 'revoked' AND length("revoke_reason") BETWEEN 1 AND 400)),
	CONSTRAINT "personal_access_token_expiry_check" CHECK("expires_at" >= strftime('%Y-%m-%dT%H:%M:%SZ', "created_at", '+1 days', '-5 minutes') AND "expires_at" <= strftime('%Y-%m-%dT%H:%M:%SZ', "created_at", '+90 days', '+5 minutes')),
	CONSTRAINT "personal_access_token_version_check" CHECK("version" >= 1),
	CONSTRAINT "personal_access_token_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at")),
	CONSTRAINT "personal_access_token_last_used_at_check" CHECK("last_used_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "last_used_at")),
	CONSTRAINT "personal_access_token_revoked_at_check" CHECK("revoked_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "revoked_at")),
	CONSTRAINT "personal_access_token_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "personal_access_token_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `personal_access_token_token_hash_uq` ON `personal_access_token` (`token_hash`);--> statement-breakpoint
CREATE INDEX `personal_access_token_user_id_status_idx` ON `personal_access_token` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `personal_access_token_last_mutation_id_idx` ON `personal_access_token` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `task_evidence_provenance` (
	`id` text PRIMARY KEY NOT NULL,
	`task_evidence_id` text NOT NULL,
	`task_id` text NOT NULL,
	`provider` text NOT NULL,
	`repo_full_name` text NOT NULL,
	`external_id` text NOT NULL,
	`head_sha` text,
	`event_type` text NOT NULL,
	`source_actor` text NOT NULL,
	`source_state` text NOT NULL,
	`source_updated_at` text NOT NULL,
	`delivery_id` text NOT NULL,
	`accepted_at` text,
	`accepted_by_user_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`task_evidence_id`) REFERENCES `task_evidence`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_evidence_provenance_provider_check" CHECK("provider" IN ('github')),
	CONSTRAINT "task_evidence_provenance_repo_full_name_lower_check" CHECK("repo_full_name" = lower("repo_full_name")),
	CONSTRAINT "task_evidence_provenance_repo_full_name_check" CHECK(length("repo_full_name") BETWEEN 3 AND 140 AND "repo_full_name" NOT GLOB '*[^A-Za-z0-9._/-]*' AND "repo_full_name" GLOB '[A-Za-z0-9]*/?*' AND "repo_full_name" NOT GLOB '*/*/*' AND "repo_full_name" NOT GLOB '*/.' AND "repo_full_name" NOT GLOB '*/..'),
	CONSTRAINT "task_evidence_provenance_event_type_check" CHECK("event_type" IN ('pull_request', 'check_run')),
	CONSTRAINT "task_evidence_provenance_external_id_check" CHECK(length("external_id") <= 25 AND (("event_type" = 'pull_request' AND "external_id" GLOB 'pr:[1-9]*' AND substr("external_id", 4) NOT GLOB '*[^0-9]*') OR ("event_type" = 'check_run' AND "external_id" GLOB 'check:[1-9]*' AND substr("external_id", 7) NOT GLOB '*[^0-9]*'))),
	CONSTRAINT "task_evidence_provenance_head_sha_check" CHECK("head_sha" IS NULL OR (length("head_sha") IN (40, 64) AND "head_sha" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "task_evidence_provenance_source_actor_check" CHECK(length("source_actor") BETWEEN 1 AND 100),
	CONSTRAINT "task_evidence_provenance_source_state_check" CHECK("source_state" IN ('open', 'closed', 'merged', 'passed', 'failed', 'pending', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required', 'stale')),
	CONSTRAINT "task_evidence_provenance_event_state_check" CHECK(("event_type" = 'pull_request') = ("source_state" IN ('open', 'closed', 'merged'))),
	CONSTRAINT "task_evidence_provenance_delivery_id_check" CHECK(length("delivery_id") BETWEEN 1 AND 128),
	CONSTRAINT "task_evidence_provenance_acceptance_check" CHECK(("accepted_at" IS NULL) = ("accepted_by_user_id" IS NULL)),
	CONSTRAINT "task_evidence_provenance_source_updated_at_check" CHECK("source_updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "source_updated_at")),
	CONSTRAINT "task_evidence_provenance_accepted_at_check" CHECK("accepted_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "accepted_at")),
	CONSTRAINT "task_evidence_provenance_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_evidence_provenance_task_evidence_id_uq` ON `task_evidence_provenance` (`task_evidence_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_evidence_provenance_replay_uq` ON `task_evidence_provenance` (`task_id`,`provider`,`repo_full_name`,`external_id`,`source_state`,`source_updated_at`);--> statement-breakpoint
CREATE INDEX `task_evidence_provenance_repo_full_name_head_sha_idx` ON `task_evidence_provenance` (`repo_full_name`,`head_sha`);--> statement-breakpoint
CREATE INDEX `task_evidence_provenance_delivery_id_idx` ON `task_evidence_provenance` (`delivery_id`);