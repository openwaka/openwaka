ALTER TABLE "slack_connection" ADD COLUMN "reply_without_mention" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "slack_channel_policy" ALTER COLUMN "reply_without_mention" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "slack_channel_policy" ALTER COLUMN "reply_without_mention" DROP NOT NULL;--> statement-breakpoint
-- False was only the default. External channels keep it: the setting never applies there, and the release still running
-- during a deploy cannot read NULL.
UPDATE "slack_channel_policy" SET "reply_without_mention" = NULL
WHERE "reply_without_mention" = false AND "allow_external_prompt" = false
  AND "thread_reply_mode" = 'preview' AND "new_posts_mode" = 'preview';
