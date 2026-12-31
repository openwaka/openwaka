ALTER TABLE "mcp_server" ADD COLUMN "pluginInstallationId" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "pluginServerName" text;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_server_plugin_service_key" ON "mcp_server" ("organizationId","pluginInstallationId","pluginServerName") WHERE "pluginInstallationId" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_plugin_binding_check" CHECK (("pluginInstallationId" IS NULL AND "pluginServerName" IS NULL) OR
    ("ownerMemberId" IS NULL AND "pluginInstallationId" IS NOT NULL AND "pluginServerName" IS NOT NULL
     AND btrim("pluginInstallationId") <> '' AND btrim("pluginServerName") <> ''));