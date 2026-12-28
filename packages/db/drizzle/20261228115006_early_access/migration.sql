CREATE TABLE "early_access_application" (
	"id" text PRIMARY KEY,
	"email" text NOT NULL,
	"company" text NOT NULL,
	"role" text NOT NULL,
	"companySize" text NOT NULL,
	"companyKind" text NOT NULL,
	"chatApps" text[] NOT NULL,
	"tools" text[] NOT NULL,
	"firstTask" text NOT NULL,
	"locale" text NOT NULL,
	"sourcePage" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewedAt" timestamp with time zone,
	"approvalEmailSentAt" timestamp with time zone,
	"tokenHash" text,
	"claimedAt" timestamp with time zone,
	"claimedUserId" text,
	"organizationId" text,
	CONSTRAINT "early_access_application_email_check" CHECK ("email" = lower("email")),
	CONSTRAINT "early_access_application_status_check" CHECK ("status" IN ('pending', 'approved', 'declined'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "credit_grant_one_early_access_per_org" ON "credit_grant" ("organizationId") WHERE (source = 'early_access'::text);--> statement-breakpoint
CREATE UNIQUE INDEX "early_access_application_email_key" ON "early_access_application" ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "early_access_application_tokenHash_key" ON "early_access_application" ("tokenHash");--> statement-breakpoint
CREATE UNIQUE INDEX "early_access_application_organizationId_key" ON "early_access_application" ("organizationId");--> statement-breakpoint
CREATE INDEX "early_access_application_status_createdAt_idx" ON "early_access_application" ("status","createdAt");--> statement-breakpoint
ALTER TABLE "early_access_application" ADD CONSTRAINT "early_access_application_claimedUserId_user_id_fkey" FOREIGN KEY ("claimedUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "early_access_application" ADD CONSTRAINT "early_access_application_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "credit_grant" DROP CONSTRAINT "credit_grant_source_check", ADD CONSTRAINT "credit_grant_source_check" CHECK ((source = ANY (ARRAY['starter'::text, 'starter_slack'::text, 'starter_chat_app'::text, 'starter_team'::text, 'early_access'::text, 'manual'::text, 'subscription'::text, 'top_up'::text, 'auto_top_up'::text])));