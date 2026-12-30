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
  deliveryPlatform: "slack" | "whatsapp" | "telegram" | "imessage" | "teams" | null;
  deliverySlackChannel: string | null;
  createdBy: PersonRef | null;
  /** Whether the current user created it. Only the creator can change where it sends results. */
  mine: boolean;
  visibility: "personal" | "org";
  status: "active" | "paused";
  createdAt: string;
  consecutiveFailures: number;
  /** The account was reconnected and the automation is still paused. Before this was recorded, a person may have paused it first. */
  pausedFor?: "reconnected" | null;
  lastRunAt: string | null;
  lastRunReceivedAt?: string | null;
  inboundUrl?: string;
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
  appTriggerConfig: Record<string, unknown> | null;
  /** When a page watch last read its page. */
  lastCheckAt: string | null;
  connectionId: string | null;
  missingSubscription: boolean;
  lastEventAt: string | null;
  webhookAuthMode?: string | null;
  lastError: string | null;
  slackChannelId: string | null;
  canManage: boolean;
};

export function eventItems(data: Record<string, unknown> | undefined): EventItem[] {
  const items = (data?.items ?? []) as (Omit<EventItem, "mine"> & { isCreator: boolean })[];
  return items.map(item => ({ ...item, mine: item.isCreator }));
}

/** The public page this source checks for changes, if it is a page watch. */
export function pageWatch({ appTriggerId, appTriggerConfig }: EventSource) {
  return appTriggerId === "web.page_changed" ? appTriggerConfig as { url: string; everyMinutes: number } : null;
}

const PAGE_PROBLEMS: [RegExp, TranslationKey][] = [
  [/timed out/, "eventPageTimeout"], [/not public/, "eventPagePrivate"], [/5 MB/, "eventPageLarge"],
  [/sign-in/i, "eventPageLogin"], [/empty|JavaScript/, "eventPageEmpty"], [/./, "eventReadFailed"],
];

/** A `problem` stops new events. A `notice` tells the member what to do next. */
export function sourceState(source: EventSource): { problem?: TranslationKey; notice?: TranslationKey } {
  if (source.kind !== "app" || !(source.lastError || source.missingSubscription)) return {};
  // A page watch has no account and keeps checking after an error.
  if (pageWatch(source)) return { problem: PAGE_PROBLEMS.find(([error]) => error.test(source.lastError ?? ""))?.[1] };
  if (!source.connectionId) return { problem: "eventAppDisconnected" };
  if (source.missingSubscription) return { notice: "eventAppReconnected" };
  return { problem: source.lastError?.includes("pause") ? "eventAppPauseFailed" : "eventAppAccess" };
}
