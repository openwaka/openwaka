CREATE TABLE "chat_participant" (
	"chatId" text,
	"organizationId" text NOT NULL,
	"memberId" text,
	"addedByUserId" text,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "chat_participant_pkey" PRIMARY KEY("chatId","memberId")
);
--> statement-breakpoint
CREATE INDEX "chat_participant_organizationId_memberId_idx" ON "chat_participant" ("organizationId","memberId");--> statement-breakpoint
ALTER TABLE "chat_participant" ADD CONSTRAINT "chat_participant_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_participant" ADD CONSTRAINT "chat_participant_memberId_member_id_fkey" FOREIGN KEY ("memberId") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_participant" ADD CONSTRAINT "chat_participant_addedByUserId_user_id_fkey" FOREIGN KEY ("addedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_participant" ADD CONSTRAINT "chat_participant_chat_fkey" FOREIGN KEY ("chatId","organizationId") REFERENCES "chat"("id","organizationId") ON DELETE CASCADE;