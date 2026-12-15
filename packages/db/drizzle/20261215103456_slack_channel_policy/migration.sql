CREATE TABLE "slack_channel_policy" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"slack_team_id" text NOT NULL,
	"slack_channel_id" text NOT NULL,
	"allow_external_prompt" boolean DEFAULT false NOT NULL,
	"thread_reply_mode" text DEFAULT 'preview' NOT NULL,
	"new_posts_mode" text DEFAULT 'preview' NOT NULL,
	"daily_external_limit" integer DEFAULT 20,
	"updated_by_user_id" text,
	"updated_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "slack_channel_policy_reply_mode" CHECK ("thread_reply_mode" IN ('preview', 'auto')),
	CONSTRAINT "slack_channel_policy_posts_mode" CHECK ("new_posts_mode" IN ('preview', 'auto')),
	CONSTRAINT "slack_channel_policy_external_auto" CHECK (NOT "allow_external_prompt" OR "thread_reply_mode" = 'auto'),
	CONSTRAINT "slack_channel_policy_daily_limit" CHECK ("daily_external_limit" IS NULL OR "daily_external_limit" BETWEEN 1 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "slack_connection" ADD COLUMN "allow_external_channels" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "slack_channel_policy_org_channel_key" ON "slack_channel_policy" ("organization_id","slack_channel_id");--> statement-breakpoint
ALTER TABLE "slack_channel_policy" ADD CONSTRAINT "slack_channel_policy_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "slack_channel_policy" ADD CONSTRAINT "slack_channel_policy_updated_by_user_id_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;