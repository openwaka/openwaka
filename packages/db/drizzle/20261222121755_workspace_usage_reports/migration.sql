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
ALTER TABLE "workspace_usage_report" ADD CONSTRAINT "workspace_usage_report_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;