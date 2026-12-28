CREATE TABLE "custom_api" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"createdByUserId" text,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"baseUrl" text NOT NULL,
	"allowedMethods" jsonb NOT NULL,
	"authType" text NOT NULL,
	"authMeta" jsonb NOT NULL,
	"credentialsSealed" text,
	"docsUrl" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"allowExternalChannels" boolean DEFAULT false NOT NULL,
	"setupTokenHash" text,
	"setupTokenExpiresAt" timestamp(3),
	"setupTokenConsumedAt" timestamp(3),
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "custom_api_auth_check" CHECK ("authType" in ('bearer','api_key_header','basic','api_key_query','hmac')),
	CONSTRAINT "custom_api_methods_check" CHECK (jsonb_typeof("allowedMethods") = 'array' and jsonb_array_length("allowedMethods") between 1 and 5
    and "allowedMethods" <@ '["GET","POST","PUT","PATCH","DELETE"]'::jsonb)
);
--> statement-breakpoint
CREATE TABLE "custom_api_tool_policy" (
	"customApiId" text,
	"method" text,
	"mode" text NOT NULL,
	"updatedByUserId" text,
	"updatedAt" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "custom_api_tool_policy_pkey" PRIMARY KEY("customApiId","method"),
	CONSTRAINT "custom_api_policy_method_check" CHECK ("method" in ('GET','POST','PUT','PATCH','DELETE')),
	CONSTRAINT "custom_api_policy_mode_check" CHECK ("mode" in ('off','auto','ask'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "custom_api_org_name_key" ON "custom_api" ("organizationId",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "custom_api_org_slug_key" ON "custom_api" ("organizationId","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_api_setup_token_key" ON "custom_api" ("setupTokenHash");--> statement-breakpoint
ALTER TABLE "custom_api" ADD CONSTRAINT "custom_api_organizationId_organization_id_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "custom_api" ADD CONSTRAINT "custom_api_createdByUserId_user_id_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "custom_api_tool_policy" ADD CONSTRAINT "custom_api_tool_policy_customApiId_custom_api_id_fkey" FOREIGN KEY ("customApiId") REFERENCES "custom_api"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "custom_api_tool_policy" ADD CONSTRAINT "custom_api_tool_policy_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;