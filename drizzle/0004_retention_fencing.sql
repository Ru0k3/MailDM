ALTER TABLE `delivery_schedules` DROP INDEX `delivery_schedules_task_uid_uq`;--> statement-breakpoint
ALTER TABLE `summary_history` MODIFY COLUMN `headline` varchar(240);--> statement-breakpoint
ALTER TABLE `summary_history` MODIFY COLUMN `overview` text;--> statement-breakpoint
ALTER TABLE `summary_history` MODIFY COLUMN `feedback` enum('up','down');--> statement-breakpoint
ALTER TABLE `summary_jobs` ADD `claim_token` varchar(64);--> statement-breakpoint
CREATE INDEX `audit_events_created_idx` ON `audit_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `delivery_schedules_status_idx` ON `delivery_schedules` (`status`);--> statement-breakpoint
CREATE INDEX `processed_source_items_first_processed_idx` ON `processed_source_items` (`first_processed_at`);--> statement-breakpoint
CREATE INDEX `summary_history_user_created_idx` ON `summary_history` (`discord_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `summary_history_created_idx` ON `summary_history` (`created_at`);--> statement-breakpoint
CREATE INDEX `summary_jobs_user_date_idx` ON `summary_jobs` (`discord_user_id`,`delivery_date`);--> statement-breakpoint
CREATE INDEX `summary_jobs_status_claimed_idx` ON `summary_jobs` (`status`,`claimed_at`);--> statement-breakpoint
CREATE INDEX `summary_jobs_created_idx` ON `summary_jobs` (`created_at`);--> statement-breakpoint
ALTER TABLE `delivery_schedules` DROP COLUMN `schedule_cron_task_uid`;--> statement-breakpoint
ALTER TABLE `discord_users` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `connected_accounts` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `oauth_states` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `ai_credentials` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `delivery_schedules` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `summary_jobs` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `summary_history` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `processed_source_items` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;--> statement-breakpoint
ALTER TABLE `audit_events` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
