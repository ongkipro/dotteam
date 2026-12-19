CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` text,
	`refresh_token_expires_at` text,
	`scope` text,
	`password` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "account_access_token_expires_at_check" CHECK("access_token_expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "access_token_expires_at")),
	CONSTRAINT "account_refresh_token_expires_at_check" CHECK("refresh_token_expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "refresh_token_expires_at")),
	CONSTRAINT "account_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "account_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `account_user_id_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE TABLE `auth_rate_limit` (
	`key` text PRIMARY KEY NOT NULL,
	`request_count` integer NOT NULL,
	`window_started_at` text NOT NULL,
	`window_expires_at` text NOT NULL,
	CONSTRAINT "auth_rate_limit_request_count_check" CHECK("request_count" >= 1),
	CONSTRAINT "auth_rate_limit_window_started_at_check" CHECK("window_started_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "window_started_at")),
	CONSTRAINT "auth_rate_limit_window_expires_at_check" CHECK("window_expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "window_expires_at"))
);
--> statement-breakpoint
CREATE INDEX `auth_rate_limit_window_expires_at_idx` ON `auth_rate_limit` (`window_expires_at`);--> statement-breakpoint
CREATE TABLE `member` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "member_role_check" CHECK("role" IN ('owner', 'director', 'cto', 'staff')),
	CONSTRAINT "member_status_check" CHECK("status" IN ('active', 'suspended', 'removed')),
	CONSTRAINT "member_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "member_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_user_id_unique` ON `member` (`user_id`);--> statement-breakpoint
CREATE INDEX `member_role_idx` ON `member` (`role`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` text NOT NULL,
	`token` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "session_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at")),
	CONSTRAINT "session_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "session_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_user_id_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX `session_expires_at_idx` ON `session` (`expires_at`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	CONSTRAINT "user_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "user_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	CONSTRAINT "verification_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at")),
	CONSTRAINT "verification_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "verification_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);