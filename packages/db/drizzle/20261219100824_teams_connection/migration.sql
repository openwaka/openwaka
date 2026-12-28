CREATE TABLE "teams_connection" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"teamsTenantId" text NOT NULL,
	"createdById" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"botId" text,
	"serviceUrl" text,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "teams_connection_organizationId_key" ON "teams_connection" ("organizationId");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_connection_teamsTenantId_key" ON "teams_connection" ("teamsTenantId");--> statement-breakpoint
ALTER TABLE "teams_connection" ADD CONSTRAINT "teams_connection_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_connection" ADD CONSTRAINT "teams_connection_createdById_user_id_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE SET NULL;