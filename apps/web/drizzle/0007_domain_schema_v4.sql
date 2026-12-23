-- TASK-096 domain schema v4 (B04-L1-02), hand-edited from drizzle-kit 0.31.11 output (Lane 1):
-- drizzle-kit rebuilt the referenced parent `project` table (a new foreign-key column forces its
-- table recreate) and emitted PRAGMA foreign_keys=OFF/ON, a no-op inside the D1 migration
-- transaction. Edits: one PRAGMA defer_foreign_keys = on (never switched off, so COMMIT still
-- checks every deferred foreign key); `project` only gains `archived_at` and
-- `archived_by_user_id` through ALTER TABLE ... ADD COLUMN with their CHECKs inline (SQLite keeps
-- the constraint names, and the Drizzle snapshot keeps the table-level checks of the same names);
-- `client_journey.current_publication_id` is DEFERRABLE INITIALLY DEFERRED (B04-L1-15: the guard
-- updates the pointer before it inserts the publication, so the key is checked at COMMIT; Drizzle
-- 0.45.4 cannot express it, so the snapshot records a plain foreign key); the unreferenced leaf
-- `project_lifecycle_event` is rebuilt with `(to_lifecycle = 'completed') = (deliverables_accepted
-- = 1)`, copying every row with its `rowid` and recreating its index. A stored `completed` row
-- with `deliverables_accepted = 0` fails that CHECK during the copy and aborts the whole migration.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `client_asset_withdrawal` (
	`id` text PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	`project_id` text NOT NULL,
	`reason` text NOT NULL,
	`withdrawn_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `client_publication_asset`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`withdrawn_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_asset_withdrawal_reason_check" CHECK(length("reason") BETWEEN 1 AND 400),
	CONSTRAINT "client_asset_withdrawal_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_asset_withdrawal_asset_id_uq` ON `client_asset_withdrawal` (`asset_id`);--> statement-breakpoint
CREATE INDEX `client_asset_withdrawal_project_id_idx` ON `client_asset_withdrawal` (`project_id`);--> statement-breakpoint
CREATE TABLE `client_external_approval` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`project_id` text NOT NULL,
	`asset_id` text,
	`approver_name` text NOT NULL,
	`channel` text NOT NULL,
	`evidence_reference` text NOT NULL,
	`approved_on_date` text NOT NULL,
	`note` text,
	`recorded_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`publication_id`) REFERENCES `client_publication`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `client_publication_asset`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_external_approval_approver_name_check" CHECK(length("approver_name") BETWEEN 1 AND 120),
	CONSTRAINT "client_external_approval_channel_check" CHECK("channel" IN ('whatsapp', 'email', 'meeting', 'other')),
	CONSTRAINT "client_external_approval_evidence_reference_check" CHECK(length("evidence_reference") BETWEEN 1 AND 500),
	CONSTRAINT "client_external_approval_approved_on_date_check" CHECK(date("approved_on_date") IS "approved_on_date"),
	CONSTRAINT "client_external_approval_note_check" CHECK("note" IS NULL OR length("note") BETWEEN 1 AND 1000),
	CONSTRAINT "client_external_approval_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE INDEX `client_external_approval_publication_id_created_at_idx` ON `client_external_approval` (`publication_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `client_journey` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`draft_json` text NOT NULL,
	`current_publication_id` text,
	`last_published_at` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`current_publication_id`) REFERENCES `client_publication`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_journey_draft_json_check" CHECK(length("draft_json") <= 32768 AND json_valid("draft_json")),
	CONSTRAINT "client_journey_published_check" CHECK("current_publication_id" IS NULL OR "last_published_at" IS NOT NULL),
	CONSTRAINT "client_journey_version_check" CHECK("version" >= 1),
	CONSTRAINT "client_journey_last_published_at_check" CHECK("last_published_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "last_published_at")),
	CONSTRAINT "client_journey_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "client_journey_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_journey_project_id_uq` ON `client_journey` (`project_id`);--> statement-breakpoint
CREATE INDEX `client_journey_last_mutation_id_idx` ON `client_journey` (`last_mutation_id`);--> statement-breakpoint
CREATE TABLE `client_publication` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`pub_version` integer NOT NULL,
	`payload_json` text NOT NULL,
	`content_hash` text NOT NULL,
	`source_versions_json` text NOT NULL,
	`previous_publication_id` text,
	`change_note` text,
	`published_by_user_id` text NOT NULL,
	`published_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`previous_publication_id`) REFERENCES `client_publication`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`published_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_publication_pub_version_check" CHECK(typeof("pub_version") = 'integer' AND "pub_version" >= 1),
	CONSTRAINT "client_publication_payload_json_check" CHECK(length("payload_json") <= 65536 AND json_valid("payload_json")),
	CONSTRAINT "client_publication_content_hash_check" CHECK(length("content_hash") = 64 AND "content_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "client_publication_source_versions_json_check" CHECK(length("source_versions_json") <= 4096 AND json_valid("source_versions_json")),
	CONSTRAINT "client_publication_previous_check" CHECK("previous_publication_id" IS NULL OR "previous_publication_id" <> "id"),
	CONSTRAINT "client_publication_change_note_check" CHECK("change_note" IS NULL OR length("change_note") BETWEEN 1 AND 400),
	CONSTRAINT "client_publication_published_at_check" CHECK("published_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "published_at")),
	CONSTRAINT "client_publication_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_publication_project_id_pub_version_uq` ON `client_publication` (`project_id`,`pub_version`);--> statement-breakpoint
CREATE TABLE `client_publication_asset` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`project_id` text NOT NULL,
	`public_id` text NOT NULL,
	`kind` text NOT NULL,
	`file_revision_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`publication_id`) REFERENCES `client_publication`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`file_revision_id`) REFERENCES `file_revision`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_publication_asset_public_id_check" CHECK(length("public_id") BETWEEN 16 AND 64 AND "public_id" NOT GLOB '*[^A-Za-z0-9_-]*'),
	CONSTRAINT "client_publication_asset_kind_check" CHECK("kind" IN ('image', 'pdf', 'link')),
	CONSTRAINT "client_publication_asset_file_revision_check" CHECK(("kind" = 'link') = ("file_revision_id" IS NULL)),
	CONSTRAINT "client_publication_asset_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_publication_asset_publication_id_public_id_uq` ON `client_publication_asset` (`publication_id`,`public_id`);--> statement-breakpoint
CREATE INDEX `client_publication_asset_file_revision_id_idx` ON `client_publication_asset` (`file_revision_id`);--> statement-breakpoint
CREATE TABLE `client_publication_withdrawal` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`project_id` text NOT NULL,
	`reason` text NOT NULL,
	`withdrawn_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`publication_id`) REFERENCES `client_publication`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`withdrawn_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_publication_withdrawal_reason_check" CHECK(length("reason") BETWEEN 1 AND 400),
	CONSTRAINT "client_publication_withdrawal_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_publication_withdrawal_publication_id_uq` ON `client_publication_withdrawal` (`publication_id`);--> statement-breakpoint
CREATE INDEX `client_publication_withdrawal_project_id_idx` ON `client_publication_withdrawal` (`project_id`);--> statement-breakpoint
CREATE TABLE `share_link` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`label` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`expires_at` text,
	`final_handover` integer DEFAULT false NOT NULL,
	`pinned_publication_id` text,
	`revoked_at` text,
	`revoked_by_user_id` text,
	`revoke_reason` text,
	`created_by_user_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`last_mutation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pinned_publication_id`) REFERENCES `client_publication`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "share_link_token_hash_check" CHECK(length("token_hash") = 64 AND "token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "share_link_label_check" CHECK(length("label") BETWEEN 1 AND 80),
	CONSTRAINT "share_link_status_check" CHECK("status" IN ('active', 'revoked')),
	CONSTRAINT "share_link_revocation_check" CHECK(("status" = 'revoked') = ("revoked_at" IS NOT NULL) AND ("revoked_at" IS NULL) = ("revoked_by_user_id" IS NULL)),
	CONSTRAINT "share_link_revoke_reason_check" CHECK("revoke_reason" IS NULL OR ("status" = 'revoked' AND length("revoke_reason") BETWEEN 1 AND 400)),
	CONSTRAINT "share_link_final_handover_check" CHECK("final_handover" IN (0, 1) AND ("final_handover" = 1) = ("pinned_publication_id" IS NOT NULL) AND ("final_handover" = 0 OR "expires_at" IS NOT NULL)),
	CONSTRAINT "share_link_version_check" CHECK("version" >= 1),
	CONSTRAINT "share_link_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at")),
	CONSTRAINT "share_link_revoked_at_check" CHECK("revoked_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "revoked_at")),
	CONSTRAINT "share_link_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "share_link_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_link_token_hash_uq` ON `share_link` (`token_hash`);--> statement-breakpoint
CREATE INDEX `share_link_project_id_status_idx` ON `share_link` (`project_id`,`status`);--> statement-breakpoint
CREATE INDEX `share_link_last_mutation_id_idx` ON `share_link` (`last_mutation_id`);--> statement-breakpoint
-- Leaf rebuild: nothing references `project_lifecycle_event`; every 0006 row, rowid and index is kept.
CREATE TABLE `__new_project_lifecycle_event` (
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
	CONSTRAINT "project_lifecycle_event_deliverables_accepted_check" CHECK("deliverables_accepted" IN (0, 1) AND ("to_lifecycle" = 'completed') = ("deliverables_accepted" = 1)),
	CONSTRAINT "project_lifecycle_event_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
INSERT INTO `__new_project_lifecycle_event`(rowid, "id", "project_id", "actor_user_id", "from_lifecycle", "to_lifecycle", "reason", "next_review_date", "deliverables_accepted", "created_at") SELECT rowid, "id", "project_id", "actor_user_id", "from_lifecycle", "to_lifecycle", "reason", "next_review_date", "deliverables_accepted", "created_at" FROM `project_lifecycle_event`;--> statement-breakpoint
DROP TABLE `project_lifecycle_event`;--> statement-breakpoint
ALTER TABLE `__new_project_lifecycle_event` RENAME TO `project_lifecycle_event`;--> statement-breakpoint
CREATE INDEX `project_lifecycle_event_project_id_created_at_idx` ON `project_lifecycle_event` (`project_id`,`created_at`);--> statement-breakpoint
-- Parent table: ADD COLUMN only, never a rebuild.
ALTER TABLE `project` ADD `archived_at` text CONSTRAINT "project_archived_at_check" CHECK("archived_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "archived_at"));--> statement-breakpoint
ALTER TABLE `project` ADD `archived_by_user_id` text REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action CONSTRAINT "project_archive_stamp_check" CHECK(("archived_at" IS NULL) = ("archived_by_user_id" IS NULL));