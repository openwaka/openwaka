CREATE TABLE "doc_domain" (
	"hostname" text PRIMARY KEY,
	"organizationId" text,
	"docId" text,
	"verifiedAt" timestamp(3),
	"createdAt" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "doc_domain_organizationId_docId_idx" ON "doc_domain" ("organizationId","docId");--> statement-breakpoint
ALTER TABLE "doc_domain" ADD CONSTRAINT "doc_domain_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "doc_domain" ADD CONSTRAINT "doc_domain_doc_fkey" FOREIGN KEY ("organizationId","docId") REFERENCES "doc"("organizationId","id") ON DELETE SET NULL;