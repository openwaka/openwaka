ALTER TABLE "slack_channel_policy" ADD COLUMN "allow_external_prompt_override" boolean;--> statement-breakpoint
ALTER TABLE "slack_connection" ADD COLUMN "default_allow_external_prompt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "slack_channel_policy" SET "allow_external_prompt_override" = true WHERE "allow_external_prompt" = true;
