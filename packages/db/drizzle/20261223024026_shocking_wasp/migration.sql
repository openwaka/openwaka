ALTER TABLE "event_source" ADD COLUMN "connectionId" text;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "appTriggerId" text;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "appTriggerConfig" jsonb;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "appSubscriptionId" text;--> statement-breakpoint
CREATE UNIQUE INDEX "event_source_subscription_key" ON "event_source" ("appSubscriptionId");--> statement-breakpoint
ALTER TABLE "event_source" ADD CONSTRAINT "event_source_connectionId_connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "connection"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_source" DROP CONSTRAINT "event_source_kind", ADD CONSTRAINT "event_source_kind" CHECK ("kind" IN ('webhook','slack_channel','app'));--> statement-breakpoint
ALTER TABLE "event_source" DROP CONSTRAINT "event_source_config", ADD CONSTRAINT "event_source_config" CHECK ((
    "kind" = 'app' AND "appTriggerId" IS NOT NULL AND "appTriggerConfig" IS NOT NULL
    AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
    AND "setupTokenExpiresAt" IS NULL AND "setupTokenConsumedAt" IS NULL
    AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL
  ) OR (
    "connectionId" IS NULL AND "appTriggerId" IS NULL AND "appTriggerConfig" IS NULL AND "appSubscriptionId" IS NULL
    AND ((
        "kind" = 'slack_channel' AND "ownerMemberId" IS NOT NULL AND "slackTeamId" IS NOT NULL
        AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
      ) OR (
        "kind" = 'webhook' AND "webhookAuthMode" IS NOT NULL AND "webhookSecretSealed" IS NOT NULL
        AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL
    ))
  ));