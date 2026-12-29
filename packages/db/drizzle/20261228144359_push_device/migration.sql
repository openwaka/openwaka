CREATE TABLE "push_device" (
	"token" text PRIMARY KEY,
	"platform" text NOT NULL,
	"sessionId" text NOT NULL,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "push_device_platform_check" CHECK ("platform" IN ('ios', 'android'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "push_device_sessionId_key" ON "push_device" ("sessionId");--> statement-breakpoint
ALTER TABLE "push_device" ADD CONSTRAINT "push_device_sessionId_session_id_fkey" FOREIGN KEY ("sessionId") REFERENCES "session"("id") ON DELETE CASCADE;