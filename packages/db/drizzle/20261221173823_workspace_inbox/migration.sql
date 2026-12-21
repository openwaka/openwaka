CREATE TABLE "workspace_inbox" (
	"organizationId" text PRIMARY KEY,
	"localPart" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_inbox_sender" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"pattern" text NOT NULL,
	"kind" text NOT NULL,
	"addedByUserId" text,
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "workspace_inbox_sender_kind_check" CHECK ("kind" IN ('email', 'domain'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_inbox_localPart_key" ON "workspace_inbox" ("localPart");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_inbox_sender_organizationId_pattern_key" ON "workspace_inbox_sender" ("organizationId","pattern");--> statement-breakpoint
ALTER TABLE "workspace_inbox" ADD CONSTRAINT "workspace_inbox_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_inbox_sender" ADD CONSTRAINT "workspace_inbox_sender_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_inbox_sender" ADD CONSTRAINT "workspace_inbox_sender_addedByUserId_user_id_fkey" FOREIGN KEY ("addedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;