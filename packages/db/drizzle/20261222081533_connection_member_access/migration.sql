CREATE TABLE "connection_member_access" (
	"connectionId" text,
	"organizationId" text NOT NULL,
	"memberId" text,
	"grantedByUserId" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "connection_member_access_pkey" PRIMARY KEY("connectionId","memberId")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "connection_org_id_key" ON "connection" ("organizationId","id");--> statement-breakpoint
CREATE INDEX "connection_member_access_organizationId_memberId_idx" ON "connection_member_access" ("organizationId","memberId");--> statement-breakpoint
ALTER TABLE "connection_member_access" ADD CONSTRAINT "connection_member_access_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_member_access" ADD CONSTRAINT "connection_member_access_memberId_member_id_fkey" FOREIGN KEY ("memberId") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_member_access" ADD CONSTRAINT "connection_member_access_grantedByUserId_user_id_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "connection_member_access" ADD CONSTRAINT "connection_member_access_connection_fkey" FOREIGN KEY ("organizationId","connectionId") REFERENCES "connection"("organizationId","id") ON DELETE CASCADE;
--> statement-breakpoint
UPDATE "connection" SET "connectedByUserId" = NULL
WHERE "ownerMemberId" IS NULL;
--> statement-breakpoint
UPDATE "connection" AS c SET "connectedByUserId" = m."userId"
FROM "member" AS m WHERE c."ownerMemberId" = m."id";
