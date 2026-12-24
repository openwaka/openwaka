ALTER TABLE "event_source" ADD COLUMN "teamsChannelId" text;--> statement-breakpoint
ALTER TABLE "event_source" DROP CONSTRAINT "event_source_kind", ADD CONSTRAINT "event_source_kind" CHECK ("kind" IN ('webhook','slack_channel','teams_channel','app'));--> statement-breakpoint
ALTER TABLE "event_source" DROP CONSTRAINT "event_source_config", ADD CONSTRAINT "event_source_config" CHECK ((
    "kind" = 'app' AND "appTriggerId" IS NOT NULL AND "appTriggerConfig" IS NOT NULL
    AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
    AND "setupTokenExpiresAt" IS NULL AND "setupTokenConsumedAt" IS NULL
    AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL AND "teamsChannelId" IS NULL
  ) OR (
    "connectionId" IS NULL AND "appTriggerId" IS NULL AND "appTriggerConfig" IS NULL AND "appSubscriptionId" IS NULL
    AND ((
        "kind" = 'slack_channel' AND "ownerMemberId" IS NOT NULL AND "slackTeamId" IS NOT NULL
        AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL AND "teamsChannelId" IS NULL
      ) OR (
        "kind" = 'teams_channel' AND "ownerMemberId" IS NOT NULL AND "teamsChannelId" IS NOT NULL
        AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
        AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL
      ) OR (
        "kind" = 'webhook' AND "webhookAuthMode" IS NOT NULL AND "webhookSecretSealed" IS NOT NULL
        AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL AND "teamsChannelId" IS NULL
    ))
  ));