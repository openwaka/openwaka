CREATE TABLE "activity_item" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"userId" text NOT NULL,
	"kind" text NOT NULL,
	"title" text,
	"outcome" text,
	"at" timestamp(3),
	"channel" text,
	"room" text,
	"url" text,
	"reminderId" text,
	"occurrenceId" text,
	"seenAt" timestamp(3),
	"removedAt" timestamp(3),
	CONSTRAINT "activity_item_kind_check" CHECK (CASE "kind"
    WHEN 'approval' THEN "title" IS NOT NULL AND "channel" IS NOT NULL AND num_nonnulls("reminderId", "occurrenceId") = 0
    WHEN 'question' THEN "title" IS NOT NULL AND "reminderId" IS NOT NULL AND num_nonnulls("channel", "room", "url", "occurrenceId") = 0
    WHEN 'run' THEN "occurrenceId" IS NOT NULL AND num_nonnulls("title", "channel", "room", "url", "reminderId") = 0
    ELSE false END),
	CONSTRAINT "activity_item_outcome_check" CHECK ("outcome" IS NULL OR "outcome" = 'dismissed' OR CASE "kind"
    WHEN 'approval' THEN "outcome" IN ('approved', 'denied', 'expired', 'withdrawn')
    WHEN 'question' THEN "outcome" IN ('answered', 'withdrawn')
    ELSE false END),
	CONSTRAINT "activity_item_channel_check" CHECK ("channel" IS NULL OR "channel" IN ('web', 'slack', 'teams', 'telegram', 'whatsapp', 'imessage')),
	CONSTRAINT "activity_item_at_check" CHECK (("outcome" IS NULL) = ("at" IS NULL)),
	CONSTRAINT "activity_item_kept_check" CHECK (num_nonnulls("outcome", "seenAt", "removedAt") > 0)
);
--> statement-breakpoint
CREATE INDEX "activity_item_organizationId_userId_at_idx" ON "activity_item" ("organizationId","userId","at");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_item_occurrenceId_key" ON "activity_item" ("occurrenceId");--> statement-breakpoint
ALTER TABLE "activity_item" ADD CONSTRAINT "activity_item_occurrenceId_reminder_occurrence_id_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "reminder_occurrence"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "activity_item" ADD CONSTRAINT "activity_item_member_fkey" FOREIGN KEY ("organizationId","userId") REFERENCES "member"("organizationId","userId") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "activity_item" ADD CONSTRAINT "activity_item_reminder_fkey" FOREIGN KEY ("organizationId","reminderId") REFERENCES "reminder"("organizationId","id") ON DELETE CASCADE;--> statement-breakpoint
-- Runs dismissed from the Activity page in the last 7 days stay dismissed. Their old rows are no longer read.
INSERT INTO "activity_item" ("id", "organizationId", "userId", "kind", "outcome", "at", "occurrenceId")
SELECT gen_random_uuid()::text, r."organizationId", m."userId", 'run', 'dismissed', c."updated_at" AT TIME ZONE 'UTC', o."id"
FROM "chat_state_cache" c
JOIN "reminder_occurrence" o ON o."id" = split_part(c."cache_key", '/', 2)
JOIN "reminder" r ON r."id" = o."reminderId" AND r."createdByUserId" = split_part(c."cache_key", '/', 1)
JOIN "member" m ON m."organizationId" = r."organizationId" AND m."userId" = r."createdByUserId"
WHERE c."key_prefix" = 'openwaka:activity-dismissed' AND c."expires_at" > now()
ON CONFLICT DO NOTHING;
