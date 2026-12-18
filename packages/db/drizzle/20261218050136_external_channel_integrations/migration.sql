ALTER TABLE "connection" ADD COLUMN "allowExternalChannels" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "allowExternalChannels" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_external_team_only_check" CHECK ((("ownerMemberId" IS NULL) OR (NOT "allowExternalChannels")));