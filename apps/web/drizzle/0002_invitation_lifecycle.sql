CREATE TABLE `invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`invited_by_user_id` text NOT NULL,
	`accepted_user_id` text,
	`revoked_by_user_id` text,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	`revoked_at` text,
	`last_mutation_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "invitation_role_check" CHECK("role" IN ('director', 'cto', 'staff')),
	CONSTRAINT "invitation_status_check" CHECK("status" IN ('pending', 'accepted', 'revoked')),
	CONSTRAINT "invitation_state_check" CHECK(("status" = 'pending'
        AND "accepted_at" IS NULL
        AND "accepted_user_id" IS NULL
        AND "revoked_at" IS NULL
        AND "revoked_by_user_id" IS NULL)
      OR ("status" = 'accepted'
        AND "accepted_at" IS NOT NULL
        AND "accepted_user_id" IS NOT NULL
        AND "revoked_at" IS NULL
        AND "revoked_by_user_id" IS NULL)
      OR ("status" = 'revoked'
        AND "revoked_at" IS NOT NULL
        AND "revoked_by_user_id" IS NOT NULL
        AND "accepted_at" IS NULL
        AND "accepted_user_id" IS NULL)),
	CONSTRAINT "invitation_expiry_check" CHECK("expires_at" > "created_at"),
	CONSTRAINT "invitation_expires_at_check" CHECK("expires_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "expires_at")),
	CONSTRAINT "invitation_accepted_at_check" CHECK("accepted_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "accepted_at")),
	CONSTRAINT "invitation_revoked_at_check" CHECK("revoked_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "revoked_at")),
	CONSTRAINT "invitation_created_at_check" CHECK("created_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "created_at")),
	CONSTRAINT "invitation_updated_at_check" CHECK("updated_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "updated_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_token_hash_unique` ON `invitation` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invitation_email_status_idx` ON `invitation` (`email`,`status`);--> statement-breakpoint
CREATE INDEX `invitation_expires_at_idx` ON `invitation` (`expires_at`);