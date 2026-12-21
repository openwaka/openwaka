CREATE TABLE "team_request" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"senderMemberId" text,
	"senderUserId" text,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"prompt" text NOT NULL,
	"note" text,
	"audience" text NOT NULL,
	"requestedConnectionProvider" text,
	"dueAt" timestamp(3),
	"status" text DEFAULT 'open' NOT NULL,
	"withdrawnAt" timestamp(3),
	"senderPlatform" text DEFAULT 'web' NOT NULL,
	"senderChannelId" text,
	"senderThreadId" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "team_request_audience" CHECK ("audience" IN ('specific','all')),
	CONSTRAINT "team_request_status" CHECK ("status" IN ('open','withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "team_request_recipient" (
	"id" text PRIMARY KEY,
	"requestId" text NOT NULL,
	"organizationId" text NOT NULL,
	"recipientMemberId" text NOT NULL,
	"recipientUserId" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"editedPrompt" text,
	"sharedConnectionId" text,
	"runChannel" text,
	"reportText" text,
	"needsSenderAttention" boolean DEFAULT false NOT NULL,
	"remindedDueAt" timestamp(3),
	"decidedAt" timestamp(3),
	"reportedAt" timestamp(3),
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "team_request_recipient_status" CHECK ("status" IN ('pending','accepted','running','completed','declined','withdrawn','failed')),
	CONSTRAINT "team_request_recipient_run_channel" CHECK ("runChannel" IN ('web','slack_dm'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "team_request_recipient_member_key" ON "team_request_recipient" ("requestId","recipientMemberId");--> statement-breakpoint
CREATE INDEX "team_request_recipient_inbox_idx" ON "team_request_recipient" ("organizationId","recipientMemberId","status");--> statement-breakpoint
ALTER TABLE "team_request" ADD CONSTRAINT "team_request_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_request" ADD CONSTRAINT "team_request_senderMemberId_member_id_fkey" FOREIGN KEY ("senderMemberId") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "team_request" ADD CONSTRAINT "team_request_senderUserId_user_id_fkey" FOREIGN KEY ("senderUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "team_request_recipient" ADD CONSTRAINT "team_request_recipient_requestId_team_request_id_fkey" FOREIGN KEY ("requestId") REFERENCES "team_request"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_request_recipient" ADD CONSTRAINT "team_request_recipient_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_request_recipient" ADD CONSTRAINT "team_request_recipient_recipientMemberId_member_id_fkey" FOREIGN KEY ("recipientMemberId") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_request_recipient" ADD CONSTRAINT "team_request_recipient_recipientUserId_user_id_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "team_request_recipient" ADD CONSTRAINT "team_request_recipient_sharedConnectionId_connection_id_fkey" FOREIGN KEY ("sharedConnectionId") REFERENCES "connection"("id") ON DELETE SET NULL;