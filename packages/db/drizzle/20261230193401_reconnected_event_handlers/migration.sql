-- Before this release a reconnect paused every automation on the account without recording why, including those a person
-- had already paused. The two cannot be told apart, so keep all of them in progress until someone resumes or completes
-- them. -1 is RECONNECT_PAUSE. Three or more failures already explain a pause.
UPDATE "event_handler" AS h SET "consecutiveFailures" = -1
FROM "event_source" AS s
WHERE h."sourceId" = s."id" AND h."organizationId" = s."organizationId"
  AND h."status" = 'paused' AND h."reminderId" IS NULL AND h."consecutiveFailures" BETWEEN 0 AND 2
  AND s."kind" = 'app' AND s."connectionId" IS NOT NULL AND s."appSubscriptionId" IS NULL
  AND s."lastError" = 'The account was reconnected. Resume to continue.';
