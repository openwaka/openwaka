CREATE TABLE "connection_tool_policy" (
	"connectionId" text,
	"actionId" text,
	"mode" text NOT NULL,
	"updatedByUserId" text,
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "connection_tool_policy_pkey" PRIMARY KEY("connectionId","actionId"),
	CONSTRAINT "connection_tool_policy_mode_check" CHECK ("mode" IN ('off', 'auto', 'ask'))
);
--> statement-breakpoint
ALTER TABLE "connection_tool_policy" ADD CONSTRAINT "connection_tool_policy_connectionId_connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_tool_policy" ADD CONSTRAINT "connection_tool_policy_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;