ALTER TABLE `oauth_states` ADD `expected_account_email` varchar(320);--> statement-breakpoint
ALTER TABLE `oauth_states` ADD `expected_connected_account_id` int;