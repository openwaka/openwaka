CREATE TABLE "teams_auto_join_block" (
	"organizationId" text,
	"teamsTenantId" text,
	"teamsUserId" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "teams_auto_join_block_pkey" PRIMARY KEY("organizationId","teamsTenantId","teamsUserId")
);
--> statement-breakpoint
CREATE TABLE "teams_bind_code" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"createdById" text NOT NULL,
	"codeHash" text NOT NULL,
	"expiresAt" timestamp(3) NOT NULL,
	"consumedAt" timestamp(3),
	"createdAt" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teams_channel_policy" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"teams_tenant_id" text NOT NULL,
	"teams_conversation_id" text NOT NULL,
	"allow_external_prompt" boolean DEFAULT false NOT NULL,
	"reply_mode" text DEFAULT 'preview' NOT NULL,
	"scheduled_mode" text DEFAULT 'preview' NOT NULL,
	"updated_by_id" text,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "teams_channel_policy_reply_mode" CHECK ("reply_mode" IN ('preview', 'auto')),
	CONSTRAINT "teams_channel_policy_scheduled_mode" CHECK ("scheduled_mode" IN ('preview', 'auto')),
	CONSTRAINT "teams_channel_policy_external_auto" CHECK (NOT "allow_external_prompt" OR "reply_mode" = 'auto')
);
--> statement-breakpoint
CREATE TABLE "teams_connection" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"teamsTenantId" text NOT NULL,
	"tenantName" text NOT NULL,
	"serviceUrl" text NOT NULL,
	"botId" text,
	"allow_team_accounts_in_channels" boolean DEFAULT true NOT NULL,
	"allow_external_channels" boolean DEFAULT true NOT NULL,
	"createdById" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "teams_bind_code_codeHash_key" ON "teams_bind_code" ("codeHash");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_channel_policy_org_conversation_key" ON "teams_channel_policy" ("organization_id","teams_tenant_id","teams_conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_connection_organizationId_key" ON "teams_connection" ("organizationId");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_connection_teamsTenantId_key" ON "teams_connection" ("teamsTenantId");--> statement-breakpoint
ALTER TABLE "teams_auto_join_block" ADD CONSTRAINT "teams_auto_join_block_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_bind_code" ADD CONSTRAINT "teams_bind_code_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_bind_code" ADD CONSTRAINT "teams_bind_code_createdById_user_id_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_channel_policy" ADD CONSTRAINT "teams_channel_policy_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_channel_policy" ADD CONSTRAINT "teams_channel_policy_updated_by_id_user_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "teams_connection" ADD CONSTRAINT "teams_connection_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_connection" ADD CONSTRAINT "teams_connection_createdById_user_id_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE SET NULL;