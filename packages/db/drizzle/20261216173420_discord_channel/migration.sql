CREATE TABLE "discord_binding" (
	"member_id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"discord_user_id" text NOT NULL,
	"discord_username" text,
	"bound_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discord_channel_policy" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"guild_id" text NOT NULL,
	"discord_channel_id" text NOT NULL,
	"channel_scope" text DEFAULT 'external' NOT NULL,
	"allow_external_prompt" boolean DEFAULT false NOT NULL,
	"allowed_role_ids" text[],
	"thread_reply_mode" text DEFAULT 'preview' NOT NULL,
	"new_posts_mode" text DEFAULT 'preview' NOT NULL,
	"updated_by_user_id" text,
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "discord_channel_policy_scope" CHECK ("channel_scope" IN ('internal', 'external')),
	CONSTRAINT "discord_channel_policy_reply_mode" CHECK ("thread_reply_mode" IN ('preview', 'auto')),
	CONSTRAINT "discord_channel_policy_posts_mode" CHECK ("new_posts_mode" IN ('preview', 'auto')),
	CONSTRAINT "discord_channel_policy_external_auto" CHECK (NOT "allow_external_prompt" OR "thread_reply_mode" = 'auto'),
	CONSTRAINT "discord_channel_policy_internal_no_ext" CHECK ("channel_scope" = 'external' OR NOT "allow_external_prompt")
);
--> statement-breakpoint
CREATE TABLE "discord_connection" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"guild_id" text NOT NULL,
	"guild_name" text NOT NULL,
	"allow_external_channels" boolean DEFAULT true NOT NULL,
	"createdById" text,
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updatedAt" timestamp(3) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "discord_binding_org_user_key" ON "discord_binding" ("organization_id","discord_user_id");--> statement-breakpoint
CREATE INDEX "discord_binding_user_idx" ON "discord_binding" ("discord_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "discord_channel_policy_org_channel_key" ON "discord_channel_policy" ("organization_id","discord_channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "discord_connection_organizationId_key" ON "discord_connection" ("organizationId");--> statement-breakpoint
CREATE UNIQUE INDEX "discord_connection_guild_id_key" ON "discord_connection" ("guild_id");--> statement-breakpoint
ALTER TABLE "discord_binding" ADD CONSTRAINT "discord_binding_member_id_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "member"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "discord_binding" ADD CONSTRAINT "discord_binding_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "discord_channel_policy" ADD CONSTRAINT "discord_channel_policy_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "discord_channel_policy" ADD CONSTRAINT "discord_channel_policy_updated_by_user_id_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "discord_connection" ADD CONSTRAINT "discord_connection_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "discord_connection" ADD CONSTRAINT "discord_connection_createdById_user_id_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;