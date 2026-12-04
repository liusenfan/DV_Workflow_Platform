CREATE TABLE `bugs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner` text NOT NULL,
	`request` text NOT NULL,
	`title` text NOT NULL,
	`case_name` text NOT NULL,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`created` integer NOT NULL,
	`updated` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `accounts`(`username`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bugs_owner_id` ON `bugs` (`owner`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bugs_request` ON `bugs` (`owner`,`request`);