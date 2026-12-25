-- Until now the whole team saw only the plan and the result of an open web goal, and its owner agreed to no more than that. It now
-- reads the conversation too, so each owner decides again.
UPDATE "reminder" SET "visibility" = 'personal' FROM "chat"
WHERE "chat"."id" = "reminder"."chatId" AND "chat"."platform" = 'web' AND "reminder"."capMicros" IS NOT NULL AND "reminder"."visibility" = 'org';
