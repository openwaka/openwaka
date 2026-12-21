CREATE TABLE "proactive_routine_state" (
	"organizationId" text,
	"kind" text,
	"status" text DEFAULT 'active' NOT NULL,
	"pausedByUserId" text,
	"pauseReason" text,
	"lastRunAt" timestamp(3),
	"lastSkippedAt" timestamp(3),
	"lastSkipReason" text,
	"nextRunAt" timestamp(3),
	"proposalCount" integer DEFAULT 0 NOT NULL,
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "proactive_routine_state_pkey" PRIMARY KEY("organizationId","kind"),
	CONSTRAINT "routine_kind" CHECK ("kind" IN ('heartbeat', 'workflow_discovery')),
	CONSTRAINT "routine_status" CHECK ("status" IN ('active', 'paused', 'auto_paused')),
	CONSTRAINT "routine_reason" CHECK ("pauseReason" IN ('manual', 'small_workspace_quiet', 'free_84d_quiet')),
	CONSTRAINT "routine_proposals" CHECK ("proposalCount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workspace_usage_report" (
	"organizationId" text PRIMARY KEY,
	"status" text DEFAULT 'idle' NOT NULL,
	"reportMarkdown" text,
	"periodFrom" timestamp(3),
	"periodTo" timestamp(3),
	"generatedAt" timestamp(3),
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "usage_report_status" CHECK ("status" IN ('idle', 'generating', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "coverOutOfOffice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "proactive_routine_state" ADD CONSTRAINT "proactive_routine_state_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proactive_routine_state" ADD CONSTRAINT "proactive_routine_state_pausedByUserId_user_id_fkey" FOREIGN KEY ("pausedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "workspace_usage_report" ADD CONSTRAINT "workspace_usage_report_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;