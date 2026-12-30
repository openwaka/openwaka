ALTER TABLE "connection" ADD COLUMN "department" text;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "confirmedDepartment" text;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_department_owner_check" CHECK ((("department" IS NULL) OR ("ownerMemberId" IS NOT NULL)));