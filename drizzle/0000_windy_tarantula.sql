CREATE TABLE `sync_aliases` (
	`user_id` text NOT NULL,
	`alias_key` text NOT NULL,
	`library_id` text NOT NULL,
	PRIMARY KEY(`user_id`, `alias_key`),
	FOREIGN KEY (`user_id`,`library_id`) REFERENCES `sync_libraries`(`user_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `sync_libraries` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`grouping` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `id`)
);
--> statement-breakpoint
CREATE TABLE `sync_progress` (
	`user_id` text NOT NULL,
	`library_id` text NOT NULL,
	`book_key` text NOT NULL,
	`payload` text NOT NULL,
	`read_at` integer NOT NULL,
	`event_id` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `library_id`, `book_key`),
	FOREIGN KEY (`user_id`,`library_id`) REFERENCES `sync_libraries`(`user_id`,`id`) ON UPDATE no action ON DELETE cascade
);
