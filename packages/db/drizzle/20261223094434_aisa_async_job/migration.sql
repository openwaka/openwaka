CREATE TABLE "aisa_async_job" (
	"jobId" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"anchorMessageId" text,
	"status" text NOT NULL,
	"heldMicros" bigint NOT NULL,
	"chargedMicros" bigint,
	"readCall" jsonb,
	"nextPollAt" timestamp(3) with time zone,
	"createdAt" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"closedAt" timestamp(3) with time zone,
	CONSTRAINT "aisa_async_job_status_check" CHECK ("status" IN ('pending','settled','expired')),
	CONSTRAINT "aisa_async_job_held_check" CHECK ("heldMicros" >= 0),
	CONSTRAINT "aisa_async_job_charged_check" CHECK (("status" = 'settled') = ("chargedMicros" IS NOT NULL) AND ("chargedMicros" IS NULL OR "chargedMicros" >= 0)),
	CONSTRAINT "aisa_async_job_closed_check" CHECK (("status" = 'pending') = ("closedAt" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "aisa_async_job_due_idx" ON "aisa_async_job" ("nextPollAt") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "aisa_async_job_pending_org_idx" ON "aisa_async_job" ("organizationId") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "aisa_async_job_pending_created_idx" ON "aisa_async_job" ("createdAt") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "aisa_async_job_closed_idx" ON "aisa_async_job" ("closedAt") WHERE "status" <> 'pending';--> statement-breakpoint
CREATE INDEX "aisa_async_job_anchor_idx" ON "aisa_async_job" ("anchorMessageId") WHERE "anchorMessageId" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "aisa_async_job" ADD CONSTRAINT "aisa_async_job_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "aisa_async_job" ADD CONSTRAINT "aisa_async_job_anchorMessageId_message_id_fkey" FOREIGN KEY ("anchorMessageId") REFERENCES "message"("id") ON DELETE SET NULL;