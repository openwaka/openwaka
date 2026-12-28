CREATE TABLE "event_handler" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"sourceId" text NOT NULL,
	"title" text NOT NULL,
	"instruction" text NOT NULL,
	"filterDescription" text,
	"targetChatId" text,
	"visibility" text DEFAULT 'org' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"createdByUserId" text,
	"consecutiveFailures" integer DEFAULT 0 NOT NULL,
	"lastRunAt" timestamp(3),
	"lastError" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "event_handler_visibility" CHECK ("visibility" IN ('org','personal')),
	CONSTRAINT "event_handler_status" CHECK ("status" IN ('active','paused'))
);
--> statement-breakpoint
CREATE TABLE "event_handler_run" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"handlerId" text NOT NULL,
	"sourceId" text NOT NULL,
	"status" text NOT NULL,
	"isDryRun" boolean DEFAULT false NOT NULL,
	"eventSummary" text,
	"outputSummary" text,
	"errorMessage" text,
	"turnMessageId" text,
	"startedAt" timestamp(3),
	"finishedAt" timestamp(3),
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "event_run_status" CHECK ("status" IN ('queued','running','completed','failed','skipped','dry_run'))
);
--> statement-breakpoint
CREATE TABLE "event_source" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"createdByUserId" text,
	"ownerMemberId" text,
	"slackTeamId" text,
	"slackChannelId" text,
	"slackEventTypes" jsonb,
	"webhookAuthMode" text,
	"webhookSecretSealed" text,
	"setupTokenHash" text,
	"setupTokenExpiresAt" timestamp(3),
	"setupTokenConsumedAt" timestamp(3),
	"lastEventAt" timestamp(3),
	"lastError" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "event_source_kind" CHECK ("kind" IN ('webhook','slack_channel')),
	CONSTRAINT "event_source_status" CHECK ("status" IN ('active','paused')),
	CONSTRAINT "event_source_auth" CHECK ("webhookAuthMode" IN ('hmac_sha256','shared_token')),
	CONSTRAINT "event_source_config" CHECK ((
    "kind" = 'slack_channel' AND "ownerMemberId" IS NOT NULL AND "slackTeamId" IS NOT NULL
    AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
  ) OR (
    "kind" = 'webhook' AND "webhookAuthMode" IS NOT NULL AND "webhookSecretSealed" IS NOT NULL
    AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL
  ))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "event_handler_source_key" ON "event_handler" ("organizationId","sourceId","id");--> statement-breakpoint
CREATE INDEX "event_run_backlog_idx" ON "event_handler_run" ("organizationId","createdAt") WHERE "status" IN ('queued','running');--> statement-breakpoint
CREATE INDEX "event_run_handler_idx" ON "event_handler_run" ("handlerId","createdAt");--> statement-breakpoint
CREATE UNIQUE INDEX "event_source_org_key" ON "event_source" ("organizationId","id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_source_setup_key" ON "event_source" ("setupTokenHash");--> statement-breakpoint
CREATE INDEX "event_source_slack_idx" ON "event_source" ("slackTeamId","slackChannelId") WHERE "kind" = 'slack_channel' AND "status" = 'active';--> statement-breakpoint
CREATE INDEX "event_source_owner_idx" ON "event_source" ("ownerMemberId");--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_targetChatId_chat_id_fkey" FOREIGN KEY ("targetChatId") REFERENCES "chat"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_createdByUserId_user_id_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_source_fk" FOREIGN KEY ("organizationId","sourceId") REFERENCES "event_source"("organizationId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_handler_run" ADD CONSTRAINT "event_handler_run_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_handler_run" ADD CONSTRAINT "event_handler_run_sourceId_event_source_id_fkey" FOREIGN KEY ("sourceId") REFERENCES "event_source"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_handler_run" ADD CONSTRAINT "event_run_handler_fk" FOREIGN KEY ("organizationId","sourceId","handlerId") REFERENCES "event_handler"("organizationId","sourceId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_source" ADD CONSTRAINT "event_source_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_source" ADD CONSTRAINT "event_source_createdByUserId_user_id_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_source" ADD CONSTRAINT "event_source_ownerMemberId_member_id_fkey" FOREIGN KEY ("ownerMemberId") REFERENCES "member"("id") ON DELETE CASCADE;