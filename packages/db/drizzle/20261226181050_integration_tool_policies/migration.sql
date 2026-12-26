CREATE TABLE "mcp_server_tool_policy" (
	"mcpServerId" text,
	"toolName" text,
	"mode" text NOT NULL,
	"updatedByUserId" text,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_server_tool_policy_pkey" PRIMARY KEY("mcpServerId","toolName"),
	CONSTRAINT "mcp_server_tool_policy_mode_check" CHECK ("mode" in ('off','auto','ask'))
);
--> statement-breakpoint
CREATE TABLE "service_tool_policy" (
	"organizationId" text,
	"source" text,
	"targetId" text,
	"actionId" text,
	"mode" text NOT NULL,
	"updatedByUserId" text,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "service_tool_policy_pkey" PRIMARY KEY("organizationId","source","targetId","actionId"),
	CONSTRAINT "service_tool_policy_source_check" CHECK ("source" in ('social','ads','aisa_data')),
	CONSTRAINT "service_tool_policy_mode_check" CHECK ("mode" in ('off','auto','ask'))
);
--> statement-breakpoint
ALTER TABLE "mcp_server_tool_policy" ADD CONSTRAINT "mcp_server_tool_policy_mcpServerId_mcp_server_id_fkey" FOREIGN KEY ("mcpServerId") REFERENCES "mcp_server"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_server_tool_policy" ADD CONSTRAINT "mcp_server_tool_policy_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "service_tool_policy" ADD CONSTRAINT "service_tool_policy_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "service_tool_policy" ADD CONSTRAINT "service_tool_policy_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;