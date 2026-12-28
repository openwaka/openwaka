CREATE TABLE "reminder_tool_consent" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"reminderId" text NOT NULL,
	"connectionId" text NOT NULL,
	"connectedAccountId" text NOT NULL,
	"actionId" text NOT NULL,
	"fixed" jsonb NOT NULL,
	"variable" text[] NOT NULL,
	"approvedByUserId" text NOT NULL,
	"approvedAt" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "reminder_tool_consent_reminderId_idx" ON "reminder_tool_consent" ("reminderId");--> statement-breakpoint
ALTER TABLE "reminder_tool_consent" ADD CONSTRAINT "reminder_tool_consent_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reminder_tool_consent" ADD CONSTRAINT "reminder_tool_consent_reminder_fkey" FOREIGN KEY ("organizationId","reminderId") REFERENCES "reminder"("organizationId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reminder_tool_consent" ADD CONSTRAINT "reminder_tool_consent_connection_fkey" FOREIGN KEY ("organizationId","connectionId") REFERENCES "connection"("organizationId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reminder_tool_consent" ADD CONSTRAINT "reminder_tool_consent_member_fkey" FOREIGN KEY ("organizationId","approvedByUserId") REFERENCES "member"("organizationId","userId") ON DELETE CASCADE ON UPDATE CASCADE;