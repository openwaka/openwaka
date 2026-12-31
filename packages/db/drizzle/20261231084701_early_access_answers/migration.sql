ALTER TABLE "early_access_application" ADD COLUMN "region" text;--> statement-breakpoint
ALTER TABLE "early_access_application" ADD COLUMN "targetMarkets" text[] DEFAULT '{}'::text[] NOT NULL;