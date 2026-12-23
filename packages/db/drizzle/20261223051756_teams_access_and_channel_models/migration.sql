CREATE TABLE "teams_access_entry" (
	"connection_id" text,
	"email" text,
	"access" text NOT NULL,
	CONSTRAINT "teams_access_entry_pkey" PRIMARY KEY("connection_id","email"),
	CONSTRAINT "teams_access_entry_email_lower" CHECK ("email" = lower("email")),
	CONSTRAINT "teams_access_entry_access" CHECK ("access" IN ('allow', 'block'))
);
--> statement-breakpoint
CREATE TABLE "teams_room" (
	"connection_id" text,
	"conversation_id" text,
	"team_id" text NOT NULL,
	"default_model" text,
	CONSTRAINT "teams_room_pkey" PRIMARY KEY("connection_id","conversation_id")
);
--> statement-breakpoint
ALTER TABLE "teams_access_entry" ADD CONSTRAINT "teams_access_entry_connection_id_teams_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "teams_connection"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams_room" ADD CONSTRAINT "teams_room_connection_id_teams_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "teams_connection"("id") ON DELETE CASCADE;