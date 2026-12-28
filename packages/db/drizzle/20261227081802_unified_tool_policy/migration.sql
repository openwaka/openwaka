ALTER TABLE "service_tool_policy" DROP CONSTRAINT "service_tool_policy_source_check", ADD CONSTRAINT "service_tool_policy_source_check" CHECK ("source" in ('connector','custom_api','social','ads','aisa_data','mcp'));--> statement-breakpoint
-- The retired tables stay: the deployment before this one reads them until it is replaced.
INSERT INTO "service_tool_policy" ("organizationId", "source", "targetId", "actionId", "mode", "updatedByUserId", "updatedAt")
SELECT c."organizationId", 'connector', p."connectionId", p."actionId", p."mode", p."updatedByUserId", p."updatedAt"
FROM "connection_tool_policy" p JOIN "connection" c ON c."id" = p."connectionId"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "service_tool_policy" ("organizationId", "source", "targetId", "actionId", "mode", "updatedByUserId", "updatedAt")
SELECT a."organizationId", 'custom_api', p."customApiId", p."method", p."mode", p."updatedByUserId", p."updatedAt"
FROM "custom_api_tool_policy" p JOIN "custom_api" a ON a."id" = p."customApiId"
ON CONFLICT DO NOTHING;
