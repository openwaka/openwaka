ALTER TABLE "event_handler" ADD COLUMN "reminderId" text;--> statement-breakpoint
ALTER TABLE "event_handler" ADD COLUMN "match" jsonb;--> statement-breakpoint
ALTER TABLE "reminder" ADD COLUMN "capMicros" bigint;--> statement-breakpoint
ALTER TABLE "reminder" ADD COLUMN "board" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_org_id_key" ON "reminder" ("organizationId","id");--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_unfinished_goal_key" ON "reminder" ("chatId") WHERE "capMicros" IS NOT NULL AND "status" IN ('active', 'paused');--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_reminder_fk" FOREIGN KEY ("organizationId","reminderId") REFERENCES "reminder"("organizationId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_goal_check" CHECK (("reminderId" IS NULL AND "match" IS NULL) OR
    ("reminderId" IS NOT NULL AND "match" IS NOT NULL AND "handlerType" = 'agent'));--> statement-breakpoint
ALTER TABLE "reminder" ADD CONSTRAINT "reminder_goal_check" CHECK ("capMicros" IS NULL OR
    ("capMicros" > 0 AND "chatId" IS NOT NULL AND "kind" = 'once' AND
      "executionMode" = 'turn' AND "contextMode" IS NOT DISTINCT FROM 'conversation'));--> statement-breakpoint
ALTER TABLE "reminder" DROP CONSTRAINT "reminder_context_mode_check", ADD CONSTRAINT "reminder_context_mode_check" CHECK ((("contextMode" IS NULL) OR ("contextMode" = 'task'::text) OR (("contextMode" = 'conversation'::text) AND (visibility = 'personal'::text OR "capMicros" IS NOT NULL))));