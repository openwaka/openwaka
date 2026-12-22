CREATE TABLE "proactive_routine_state" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"pauseReason" text,
	"pausedByUserId" text,
	"pausedAt" timestamp(3),
	"lastRunAt" timestamp(3),
	"lastDeliveredAt" timestamp(3),
	"nextEligibleAt" timestamp(3),
	"proposalCount" integer DEFAULT 0 NOT NULL,
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "proactive_routine_state_kind_check" CHECK ("kind" IN ('heartbeat', 'workflow_discovery')),
	CONSTRAINT "proactive_routine_state_pause_check" CHECK (("status" = 'active' AND "pauseReason" IS NULL) OR ("status" = 'paused' AND "pauseReason" IS NOT NULL AND "pauseReason" IN ('manual', 'not_enabled', 'quiet_small_workspace', 'quiet_free_84d'))),
	CONSTRAINT "proactive_routine_state_proposal_check" CHECK ("proposalCount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "coverOutOfOffice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "lastHumanActivityAt" timestamp(3);--> statement-breakpoint
CREATE UNIQUE INDEX "proactive_routine_state_org_kind_key" ON "proactive_routine_state" ("organizationId","kind");--> statement-breakpoint
CREATE INDEX "proactive_routine_state_due_idx" ON "proactive_routine_state" ("nextEligibleAt") WHERE "status" = 'active';--> statement-breakpoint
ALTER TABLE "proactive_routine_state" ADD CONSTRAINT "proactive_routine_state_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proactive_routine_state" ADD CONSTRAINT "proactive_routine_state_pausedByUserId_user_id_fkey" FOREIGN KEY ("pausedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
-- The routines post in Slack and use credits. Teams that already have Slack start with both paused, until an admin resumes them.
INSERT INTO "proactive_routine_state" ("id", "organizationId", "kind", "status", "pauseReason", "pausedAt")
SELECT gen_random_uuid()::text, "organizationId", kind, 'paused', 'not_enabled', now()
FROM "slack_connection", unnest(ARRAY['heartbeat', 'workflow_discovery']) AS kind;
