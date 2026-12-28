CREATE TABLE "browser_sign_in" (
	"id" text PRIMARY KEY,
	"organizationId" text NOT NULL,
	"userId" text NOT NULL,
	"site" text NOT NULL,
	"stateSealed" text NOT NULL,
	"allowedHosts" text[] NOT NULL,
	"createdAt" timestamp(3) DEFAULT now() NOT NULL,
	"lastUsedAt" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "browser_sign_in_organizationId_userId_site_key" ON "browser_sign_in" ("organizationId","userId","site");--> statement-breakpoint
ALTER TABLE "browser_sign_in" ADD CONSTRAINT "browser_sign_in_member_fkey" FOREIGN KEY ("organizationId","userId") REFERENCES "member"("organizationId","userId") ON DELETE CASCADE;