DROP INDEX "custom_api_org_name_key";--> statement-breakpoint
DROP INDEX "mcp_server_organizationId_name_key";--> statement-breakpoint
ALTER TABLE "custom_api" ADD COLUMN "ownerMemberId" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "ownerMemberId" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "allowMemberCustomTools" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ALTER COLUMN "allowMemberCustomTools" SET DEFAULT true;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_api_team_name_key" ON "custom_api" ("organizationId",lower("name")) WHERE ("ownerMemberId" IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "custom_api_personal_name_key" ON "custom_api" ("organizationId","ownerMemberId",lower("name")) WHERE ("ownerMemberId" IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_server_team_name_key" ON "mcp_server" ("organizationId","name") WHERE ("ownerMemberId" IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_server_personal_name_key" ON "mcp_server" ("organizationId","ownerMemberId","name") WHERE ("ownerMemberId" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "custom_api" ADD CONSTRAINT "custom_api_ownerMemberId_fkey" FOREIGN KEY ("ownerMemberId") REFERENCES "member"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_ownerMemberId_fkey" FOREIGN KEY ("ownerMemberId") REFERENCES "member"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "custom_api" ADD CONSTRAINT "custom_api_external_team_only_check" CHECK ((("ownerMemberId" IS NULL) OR (NOT "allowExternalChannels")));--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_external_team_only_check" CHECK ((("ownerMemberId" IS NULL) OR (NOT "allowExternalChannels")));