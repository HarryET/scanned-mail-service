ALTER TABLE `letters` ADD `subject` text;--> statement-breakpoint
ALTER TABLE `letters` ADD `summary` text;--> statement-breakpoint
ALTER TABLE `letters` ADD `category` text;--> statement-breakpoint
ALTER TABLE `letters` ADD `sender` text;--> statement-breakpoint
ALTER TABLE `letters` ADD `urgency` text;--> statement-breakpoint
ALTER TABLE `letters` ADD `action_required` integer;--> statement-breakpoint
ALTER TABLE `letters` ADD `due_date` integer;--> statement-breakpoint
CREATE INDEX `letters_category_idx` ON `letters` (`category`);--> statement-breakpoint
CREATE INDEX `letters_urgency_idx` ON `letters` (`urgency`);