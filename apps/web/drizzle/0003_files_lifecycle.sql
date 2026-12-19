CREATE TABLE `file_object` (
	`id` text PRIMARY KEY NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`deleted_at` text,
	`deleted_by_user_id` text,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "file_object_tombstone_check" CHECK(("deleted_at" IS NULL) = ("deleted_by_user_id" IS NULL)),
	CONSTRAINT "file_object_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "file_object_deleted_at_check" CHECK("deleted_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "deleted_at"))
);
--> statement-breakpoint
CREATE TABLE `file_revision` (
	`id` text PRIMARY KEY NOT NULL,
	`file_object_id` text NOT NULL,
	`revision_number` integer NOT NULL,
	`object_key` text NOT NULL,
	`original_filename` text NOT NULL,
	`content_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `upload_reservation`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`file_object_id`) REFERENCES `file_object`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "file_revision_revision_number_check" CHECK("revision_number" >= 1),
	CONSTRAINT "file_revision_content_type_check" CHECK("content_type" IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "file_revision_byte_size_check" CHECK("byte_size" >= 1),
	CONSTRAINT "file_revision_sha256_check" CHECK(length("sha256") = 64 AND "sha256" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "file_revision_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `file_revision_object_key_uq` ON `file_revision` (`object_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `file_revision_file_object_number_uq` ON `file_revision` (`file_object_id`,`revision_number`);--> statement-breakpoint
CREATE TABLE `upload_reservation` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`file_object_id` text NOT NULL,
	`object_key` text NOT NULL,
	`original_filename` text NOT NULL,
	`declared_byte_size` integer NOT NULL,
	`status` text DEFAULT 'uploading' NOT NULL,
	`failure_reason` text,
	`reserved_by_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`reserved_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "upload_reservation_kind_check" CHECK("kind" IN ('create', 'replace')),
	CONSTRAINT "upload_reservation_status_check" CHECK("status" IN ('uploading', 'failed', 'attached')),
	CONSTRAINT "upload_reservation_failure_reason_check" CHECK(("status" = 'failed') = ("failure_reason" IS NOT NULL) AND ("failure_reason" IS NULL OR "failure_reason" IN ('SIZE_LIMIT_EXCEEDED', 'LENGTH_MISMATCH', 'SIGNATURE_REJECTED', 'TYPE_MISMATCH', 'UPLOAD_INTERRUPTED', 'STORAGE_FAILED', 'OBJECT_KEY_TAKEN', 'ATTACH_REJECTED'))),
	CONSTRAINT "upload_reservation_declared_byte_size_check" CHECK("declared_byte_size" >= 1),
	CONSTRAINT "upload_reservation_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "upload_reservation_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_reservation_object_key_uq` ON `upload_reservation` (`object_key`);--> statement-breakpoint
CREATE INDEX `upload_reservation_status_created_at_idx` ON `upload_reservation` (`status`,`created_at`);