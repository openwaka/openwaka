CREATE TABLE "doc_version_source" (
	"versionId" text,
	"name" text,
	"memberId" text NOT NULL,
	"connectionId" text,
	"customApiId" text,
	"mcpServerId" text,
	"operation" text NOT NULL,
	"input" jsonb NOT NULL,
	"selection" jsonb NOT NULL,
	"refreshMinutes" integer NOT NULL,
	"data" text,
	"fetchedAt" timestamp(3),
	"nextAttemptAt" timestamp(3) NOT NULL,
	"lastError" text,
	CONSTRAINT "doc_version_source_pkey" PRIMARY KEY("versionId","name"),
	CONSTRAINT "doc_version_source_account_check" CHECK (num_nonnulls("connectionId", "customApiId", "mcpServerId") = 1),
	CONSTRAINT "doc_version_source_refresh_check" CHECK ("refreshMinutes" >= 5),
	CONSTRAINT "doc_version_source_data_check" CHECK (octet_length("data") <= 262144)
);
--> statement-breakpoint
ALTER TABLE "doc_version_source" ADD CONSTRAINT "doc_version_source_versionId_doc_version_id_fkey" FOREIGN KEY ("versionId") REFERENCES "doc_version"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_version_source" ADD CONSTRAINT "doc_version_source_memberId_member_id_fkey" FOREIGN KEY ("memberId") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_version_source" ADD CONSTRAINT "doc_version_source_connectionId_connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "connection"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_version_source" ADD CONSTRAINT "doc_version_source_customApiId_custom_api_id_fkey" FOREIGN KEY ("customApiId") REFERENCES "custom_api"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "doc_version_source" ADD CONSTRAINT "doc_version_source_mcpServerId_mcp_server_id_fkey" FOREIGN KEY ("mcpServerId") REFERENCES "mcp_server"("id") ON DELETE CASCADE;