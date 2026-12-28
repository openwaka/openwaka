-- allow-destructive: retired by #561; all rows migrated to service_tool_policy and production verified zero drift after deploy
DROP TABLE "connection_tool_policy";--> statement-breakpoint
-- allow-destructive: retired by #561; all rows migrated to service_tool_policy and production verified zero drift after deploy
DROP TABLE "custom_api_tool_policy";