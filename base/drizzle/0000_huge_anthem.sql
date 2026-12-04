CREATE TABLE `accounts` (
	`username` text PRIMARY KEY NOT NULL,
	`display` text NOT NULL,
	`team` text NOT NULL,
	`salt` text NOT NULL,
	`digest` text NOT NULL,
	`status` text NOT NULL,
	`role` text NOT NULL,
	`created` integer NOT NULL,
	`updated` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`reviewer` text,
	`owner_identity` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_owner_identity_unique` ON `accounts` (`owner_identity`);--> statement-breakpoint
CREATE TABLE `auth_limits` (
	`bucket` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `limits_expiry` ON `auth_limits` (`expires`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`token` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`expires` integer NOT NULL,
	`revision` integer NOT NULL,
	FOREIGN KEY (`username`) REFERENCES `accounts`(`username`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sessions_expiry` ON `sessions` (`expires`);