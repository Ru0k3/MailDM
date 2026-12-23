ALTER TABLE `oauth_states` ADD `pending_encrypted_refresh_token` text;--> statement-breakpoint
ALTER TABLE `oauth_states` ADD `pending_account_email` varchar(320);--> statement-breakpoint
ALTER TABLE `oauth_states` ADD `confirm_token_hash` varchar(64);--> statement-breakpoint
ALTER TABLE `oauth_states` ADD `confirm_expires_at` timestamp;