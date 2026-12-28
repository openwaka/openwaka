CREATE TABLE "doc_member_access" (
	"docId" text,
	"organizationId" text NOT NULL,
	"memberId" text,
	"grantedByUserId" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "doc_member_access_pkey" PRIMARY KEY("docId","memberId")
);
--> statement-breakpoint
ALTER TABLE "doc_version" ADD COLUMN "source_format" text DEFAULT 'markdown' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "doc_organizationId_id_idx" ON "doc" ("organizationId","id");--> statement-breakpoint
CREATE INDEX "doc_member_access_organizationId_memberId_idx" ON "doc_member_access" ("organizationId","memberId");--> statement-breakpoint
ALTER TABLE "doc_member_access" ADD CONSTRAINT "doc_member_access_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_member_access" ADD CONSTRAINT "doc_member_access_memberId_member_id_fkey" FOREIGN KEY ("memberId") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_member_access" ADD CONSTRAINT "doc_member_access_grantedByUserId_user_id_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "doc_member_access" ADD CONSTRAINT "doc_member_access_doc_fkey" FOREIGN KEY ("organizationId","docId") REFERENCES "doc"("organizationId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_version" ADD CONSTRAINT "doc_version_source_format_check" CHECK (source_format IN ('markdown', 'html'));--> statement-breakpoint
ALTER TABLE "doc" DROP CONSTRAINT "doc_visibility_check", ADD CONSTRAINT "doc_visibility_check" CHECK (visibility IN ('team', 'specific', 'public'));