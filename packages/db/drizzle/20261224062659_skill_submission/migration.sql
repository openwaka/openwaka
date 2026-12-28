CREATE TABLE "skill_submission" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"createdByUserId" text,
	"channel" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"returnReason" text,
	"decidedByUserId" text,
	"decidedAt" timestamp(3),
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "skill_submission_channel" CHECK ("channel" IN ('web','whatsapp','telegram','imessage','slack','teams')),
	CONSTRAINT "skill_submission_status" CHECK ("status" IN ('pending','published','returned','replaced')),
	CONSTRAINT "skill_submission_decided" CHECK (("status" IN ('published','returned')) = ("decidedAt" IS NOT NULL)),
	CONSTRAINT "skill_submission_reason" CHECK (("status" = 'returned') = ("returnReason" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "skill_submission_pending_idx" ON "skill_submission" ("organizationId","createdAt") WHERE "status" = 'pending';--> statement-breakpoint
ALTER TABLE "skill_submission" ADD CONSTRAINT "skill_submission_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_submission" ADD CONSTRAINT "skill_submission_createdByUserId_user_id_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "skill_submission" ADD CONSTRAINT "skill_submission_decidedByUserId_user_id_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;