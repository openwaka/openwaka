import { Text, View } from "nsh";
import { t } from "nsh/i18n";

import type { EventAutomation, EventSource, ScheduledTask } from "../../../packages/protocol/src/api";
import { CHAT_APPS } from "../../../packages/protocol/src/run-problem";
import { momentText } from "./clock";
import { refusalText } from "./jobs";
import { language } from "./session";
import { dense } from "./ui";

/* What the automations that start with an event say about themselves, in the words of the console (apps/web/components/event-handlers.tsx). */

/** What Setall does by itself: at set times, or when something happens. */
export type Automation = ScheduledTask | EventAutomation;
export const isEvent = (item: Automation): item is EventAutomation => "source" in item;

/** The public page that a source reads every so often. */
const pageOf = ({ appTriggerId, appTriggerConfig }: EventSource) =>
  appTriggerId === "web.page_changed" ? appTriggerConfig as { url: string; everyMinutes: number } : null;

/** "10 minutes", "1 hour" or "7 days": the largest unit that leaves no rest. */
function everyText(minutes: number) {
  const [value, unit] = minutes % 1440 === 0 ? [minutes / 1440, "day"] : minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  // The rest of the app has a space between a number and a Chinese word.
  return new Intl.NumberFormat(language(), { style: "unit", unit, unitDisplay: "long" }).format(value).replace(/(\d)(?=\p{Script=Han})/u, "$1 ");
}

/** What starts it. */
export function startsText({ source }: EventAutomation) {
  const page = pageOf(source);
  if (page) return t("events.page", { page: page.url.replace(/^https?:\/\//, "").split(/[/?#]/)[0]!, every: everyText(page.everyMinutes) });
  if (source.kind === "webhook") return t("events.webhook");
  if (source.kind === "teams_channel") return t("events.message", { channel: `${CHAT_APPS.teams} ${source.name}` });
  if (source.kind === "slack_channel") return source.slackChannelId ? t("events.message", { channel: `${CHAT_APPS.slack} ${source.name}` }) : t("events.any_slack");
  return source.appTriggerId === "gmail.on_message_received" ? t("events.email") : t("events.app", { app: source.name.split(" · ")[0]! });
}

/** Where its results go. */
export function eventPlace({ deliveryChannel, deliveryPlatform }: EventAutomation): { channel: ScheduledTask["channel"]; text: string } {
  if (deliveryChannel === "web") return { channel: "web", text: t("tasks.web") };
  const channel = (deliveryChannel === "chat" && deliveryPlatform || "slack") as ScheduledTask["channel"];
  if (channel === "web") return { channel, text: t("tasks.web") };
  return { channel, text: channel !== "slack" ? CHAT_APPS[channel] : t(deliveryChannel === "chat" ? "events.slack_channel" : "events.slack_dm") };
}

const PAGE_PROBLEMS = [
  [/timed out/, "events.page_slow"], [/not public/, "events.page_private"], [/5 MB/, "events.page_large"],
  [/sign-in/i, "events.page_locked"], [/empty|JavaScript/, "events.page_empty"], [/./, "events.page_unread"],
] as const;

/** Why no events come. */
function sourceProblem(source: EventSource) {
  if (source.kind !== "app" || !(source.lastError || source.missingSubscription)) return null;
  const error = source.lastError ?? "";
  if (pageOf(source)) {
    const why = PAGE_PROBLEMS.find(([says]) => says.test(error))?.[1];
    return why ? t(why) + (/ \(HTTP \d+\)/.exec(error)?.[0] ?? "") : null;
  }
  if (!source.connectionId) return t("events.disconnected");
  if (source.missingSubscription) return null;
  return t(error.includes("pause") ? "events.not_paused" : "events.no_access");
}

/** Why it needs somebody's attention. Setall pauses one after three failures, so this stands beside "Paused" too. */
export const eventProblem = (item: EventAutomation) => sourceProblem(item.source) ?? (item.lastError ? t("events.failed") : null);

/** What there is to do before it goes on. */
export const eventNotice = ({ source }: EventAutomation) => source.kind === "app" && !pageOf(source) && source.connectionId && source.missingSubscription ? t("events.reconnected") : null;

/** When it last had something to do: a page is read whether or not it changed. */
export function eventLast(item: EventAutomation) {
  if (pageOf(item.source)) return item.source.lastCheckAt ? t("events.checked", { when: momentText(item.source.lastCheckAt, true) }) : null;
  return item.lastRunAt ? t("events.ran", { when: momentText(item.lastRunAt, true) }) : null;
}

/** What goes away with it. */
export const eventDeleteText = ({ source }: EventAutomation) => t(pageOf(source) ? "events.delete_page" : source.kind === "app" ? "events.delete_app" : "events.delete_body");

/** Why the server did not take a change. `resumes` is for one that was to be turned on again. */
export function eventRefusal(response: Response | null, { source }: EventAutomation, resumes: boolean, otherwise?: "tasks.delete_failed") {
  if (resumes && response?.status === 409 && source.kind === "app") return t(pageOf(source) ? "events.page_unread" : source.connectionId ? "events.no_access" : "events.disconnected");
  return refusalText(response, otherwise);
}

/** What an open row says: what Setall does each time, what went wrong, and what it was about. The app has no page for one, and no conversation. */
export function EventDetails(props: { item: EventAutomation }) {
  const size = () => dense() ? "text-[13px] leading-5" : "text-[15px] leading-[22px]";
  const facts = () => {
    const { source, lastRun, lastRunAt } = props.item;
    const page = pageOf(source);
    const skipped = lastRun?.status === "skipped";
    return [
      t("events.source", { name: page?.url ?? source.name }),
      source.lastEventAt && (source.kind === "app" || source.kind === "webhook") && !page && t("events.received", { when: momentText(source.lastEventAt, true) }),
      // The row says when that was, except of a page, where it says when Setall last looked.
      lastRunAt && (page || skipped) && [t("events.ran", { when: momentText(lastRunAt, true) }), skipped && t("events.skipped")].filter(Boolean).join(t("common.comma")),
    ].filter((fact) => typeof fact === "string");
  };
  return (
    <View testID="event-details" class={`gap-2.5 ${dense() ? "pb-4 pl-[66px] pr-5 pt-2" : "pb-4 pl-[62px] pr-4 pt-1"}`}>
      <Text class={`text-pretty text-foreground ${size()}`}>{props.item.instruction}</Text>
      <If when={props.item.filterDescription}>{(which) => <Text class={`text-pretty text-foreground ${size()}`}>{which()}</Text>}</If>
      <If when={props.item.lastError}>{(error) => <Text class={`text-destructive ${size()}`}>{error()}</Text>}</If>
      <View class="gap-0.5"><Each of={facts()} key="index">{(fact) => <Text class={`text-muted-foreground ${size()}`}>{fact()}</Text>}</Each></View>
    </View>
  );
}
