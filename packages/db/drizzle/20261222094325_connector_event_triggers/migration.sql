ALTER TABLE "event_handler" ADD COLUMN "deliveryChannel" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "connectionId" text;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "connectorService" text;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "connectorTriggerType" text;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "connectorConfig" jsonb;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "connectorCursor" jsonb;--> statement-breakpoint
ALTER TABLE "event_source" ADD COLUMN "nextPollAt" timestamp(3);--> statement-breakpoint
CREATE INDEX "event_source_poll_idx" ON "event_source" ("nextPollAt") WHERE "kind" = 'connector_trigger' AND "status" = 'active';--> statement-breakpoint
ALTER TABLE "event_source" ADD CONSTRAINT "event_source_connectionId_connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "connection"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_handler" ADD CONSTRAINT "event_handler_delivery_channel" CHECK ("deliveryChannel" IN ('web','slack_dm'));--> statement-breakpoint
ALTER TABLE "event_source" DROP CONSTRAINT "event_source_kind", ADD CONSTRAINT "event_source_kind" CHECK ("kind" IN ('webhook','slack_channel','connector_trigger'));--> statement-breakpoint
ALTER TABLE "event_source" DROP CONSTRAINT "event_source_config", ADD CONSTRAINT "event_source_config" CHECK ((
    "kind" = 'slack_channel' AND "ownerMemberId" IS NOT NULL AND "slackTeamId" IS NOT NULL
    AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
    AND "connectionId" IS NULL AND "connectorService" IS NULL AND "connectorTriggerType" IS NULL
  ) OR (
    "kind" = 'webhook' AND "webhookAuthMode" IS NOT NULL AND "webhookSecretSealed" IS NOT NULL
    AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL
    AND "connectionId" IS NULL AND "connectorService" IS NULL AND "connectorTriggerType" IS NULL
  ) OR (
    "kind" = 'connector_trigger' AND "connectionId" IS NOT NULL AND "connectorService" IS NOT NULL AND "connectorTriggerType" IS NOT NULL
    AND "webhookAuthMode" IS NULL AND "webhookSecretSealed" IS NULL AND "setupTokenHash" IS NULL
    AND "slackTeamId" IS NULL AND "slackChannelId" IS NULL AND "slackEventTypes" IS NULL
  ));