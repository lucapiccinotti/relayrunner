CREATE TABLE `chat_open_alert` (
	`channel_id` text NOT NULL,
	`issue_keys` text NOT NULL,
	`alert` text NOT NULL,
	`title` text NOT NULL,
	`since` integer NOT NULL,
	PRIMARY KEY(`channel_id`, `issue_keys`),
	FOREIGN KEY (`channel_id`) REFERENCES `chat_channel`(`id`) ON UPDATE no action ON DELETE cascade
);
