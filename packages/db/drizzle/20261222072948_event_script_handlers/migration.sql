ALTER TABLE "event_handler" ADD COLUMN "handlerType" text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_handler" ADD COLUMN "scriptSource" text;--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_type" CHECK ("handlerType" IN ('agent','script'));--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_script_cfg" CHECK (("handlerType" = 'agent' AND "scriptSource" IS NULL)
    OR ("handlerType" = 'script' AND "scriptSource" IS NOT NULL AND length(trim("scriptSource")) > 0));