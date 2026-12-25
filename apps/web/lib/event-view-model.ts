import type { TranslationKey } from "@/lib/i18n";
import type { PersonRef } from "@/lib/state";

/** An automation started by an event, as `GET /api/orgs/{orgId}/event-triggers` lists it. */
export type EventItem = {
  id: string;
  title: string;
  instruction: string;
  filterDescription: string | null;
  handlerType: "agent" | "script";
  scriptSource: string | null;
  deliveryChannel: "web" | "slack_dm" | "chat";
  deliveryPlatform: "slack" | "whatsapp" | "telegram" | "imessage" | null;
  deliverySlackChannel: string | null;
  createdBy: PersonRef | null;
  /** Whether the current user created it. Only the creator can change where it sends results. */
  mine: boolean;
  visibility: "personal" | "org";
  status: "active" | "paused";
  createdAt: string;
  lastRunAt: string | null;
  lastRun: { status: "completed" | "failed" | "skipped"; output: string | null } | null;
  lastError: string | null;
  canManage: boolean;
  source: EventSource;
};

export type EventSource = {
  id: string;
  name: string;
  kind: "webhook" | "slack_channel" | "teams_channel" | "app";
  appTriggerId: string | null;
  connectionId: string | null;
  missingSubscription: boolean;
  lastEventAt: string | null;
  lastError: string | null;
  slackChannelId: string | null;
  canManage: boolean;
};

export function eventItems(data: Record<string, unknown> | undefined): EventItem[] {
  const items = (data?.items ?? []) as (Omit<EventItem, "mine"> & { isCreator: boolean })[];
  return items.map(item => ({ ...item, mine: item.isCreator }));
}

/** A `problem` stops new events. A `notice` tells the member what to do next. */
export function sourceState(source: EventSource): { problem?: TranslationKey; notice?: TranslationKey } {
  if (source.kind !== "app" || !(source.lastError || source.missingSubscription)) return {};
  if (!source.connectionId) return { problem: "eventAppDisconnected" };
  if (source.missingSubscription) return { notice: "eventAppReconnected" };
  return { problem: source.lastError?.includes("pause") ? "eventAppPauseFailed" : "eventAppAccess" };
}
