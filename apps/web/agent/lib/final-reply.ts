import { captureProductEvent } from "../../lib/analytics/product-server";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout } from "node:timers/promises";
import { db } from "@waka/db";

import { logEvent } from "../../lib/event-log";
import { emailLocale, type Locale } from "../../lib/locale";

const notices = {
  en: "Sorry, my reply couldn't be delivered. Please ask again.",
  zh: "抱歉，我的回复未能送达。请再问一次。",
  "pt-BR": "Desculpe, não consegui entregar minha resposta. Por favor, pergunte novamente.",
  de: "Entschuldigung, meine Antwort konnte nicht zugestellt werden. Bitte fragen Sie erneut.",
} satisfies Record<Locale, string>;

type Channel = "whatsapp" | "telegram" | "slack" | "imessage" | "email";
type Failure = number | "network";
type Retry = "transient" | "rate-limit" | "scheduled";

/** Only an explicit rejection of the first post makes the whole result safe to send again. */
export class RefusedDelivery extends Error {}
type Delivery = {
  retry: Retry; channel: Channel; retries: number; sentParts: number; failure?: Failure; authorize?: () => Promise<void>;
  /** Slack's timestamp of the first message, which replies and emoji name. */
  slackTs?: string;
};
type Notice = { userId: unknown; authorize?: () => Promise<void>; post: (text: string) => Promise<unknown> };
const activeReply = new AsyncLocalStorage<Delivery>();

/** Slack rate limited the post and the retry was refused or could not start. */
export class SlackRateLimited extends Error {}

function transient(failure: Failure | undefined) {
  return failure === "network" || failure === 429 ||
    (typeof failure === "number" && failure >= 500 && failure < 600);
}

type Actor = Parameters<typeof captureProductEvent>[1];

export function deliverFinalReply<T>(channel: Channel, send: () => Promise<T>, notice?: undefined, actor?: Actor, retry?: Retry): Promise<T>;
export function deliverFinalReply<T>(channel: Channel, send: () => Promise<T>, notice: Notice, actor?: Actor): Promise<T | undefined>;
export async function deliverFinalReply<T>(channel: Channel, send: () => Promise<T>, notice?: Notice, actor?: Actor, retry: Retry = "transient") {
  const delivery: Delivery = { retry, channel, retries: 0, sentParts: 0, authorize: notice?.authorize };
  try {
    const result = await activeReply.run(delivery, send);
    if (actor) captureProductEvent("waka_reply_delivery_finished", actor, {
      channel, outcome: (channel === "slack" && !delivery.sentParts) || (channel === "whatsapp" && !result)
        ? "unconfirmed" : "sent", retry_count: delivery.retries,
      part_count: delivery.sentParts || undefined,
    });
    return result;
  } catch (error) {
    if (actor) captureProductEvent("waka_reply_delivery_finished", actor, {
      channel, outcome: delivery.sentParts ? "partial" : "failed", retry_count: delivery.retries,
      part_count: delivery.sentParts || undefined,
    });
    console.warn("Final reply delivery failed", { channel, failure: delivery.failure ?? "send_error" });
    logEvent("channel.send_failed", { platform: channel, reason: String(delivery.failure ?? "send_error") }, "ERROR");
    if (retry === "scheduled") {
      if (delivery.sentParts) throw new Error("Partial delivery", { cause: error });
      if (typeof delivery.failure === "number" && delivery.failure >= 400 && delivery.failure < 500) {
        throw new RefusedDelivery("Message refused", { cause: error });
      }
    }
    if (!notice) throw error;
    if (!transient(delivery.failure)) return;

    const user = typeof notice.userId === "string" ? await db.query.user.findFirst({ where: { id: notice.userId }, columns: { locale: true } }).then((row) => row ?? null).catch(() => null) : null;
    try {
      await notice.post(notices[emailLocale(user?.locale)]);
    } catch {
      console.warn("Final reply failure notice could not be delivered", { channel });
    }
  }
}

/** Slack documents that a post may have partly succeeded before an internal or fatal error. */
export function slackRefused(result: Record<string, unknown> | null) {
  return result?.ok === false && result.error !== "internal_error" && result.error !== "fatal_error";
}

/** Slack uses HTTP 200 for API refusals. Only a published post or shared snippet counts as a receipt. */
export function recordSlackReplyPart(operation: string, result: Record<string, unknown> | null) {
  const delivery = activeReply.getStore();
  if (delivery?.channel !== "slack") return;
  if (slackRefused(result) && delivery.retry === "scheduled") delivery.failure = 400;
  if (result?.ok === true && (operation === "chat.postMessage" || operation === "files.completeUploadExternal")) delivery.sentParts++;
  if (result?.ok === true && operation === "chat.postMessage" && typeof result.ts === "string") delivery.slackTs ??= result.ts;
}

/** Inside `send`: the timestamp of the first Slack message it posted. */
export const sentSlackTs = () => activeReply.getStore()?.slackTs;

/** SDKs can split long replies. Retry only the provider request that failed. */
export const fetchFinalReply: typeof fetch = async (input, init) => {
  const delivery = activeReply.getStore();
  if (!delivery || !isReplyRequest(delivery.channel, input, init)) return fetch(input, init);

  const attempt = async () => {
    // A split message or retry can outlive the authorization for the original post.
    await delivery.authorize?.();
    try {
      const response = await fetch(input, init);
      delivery.failure = response.ok ? undefined : response.status;
      return { response };
    } catch (error) {
      delivery.failure = "network";
      return { error };
    }
  };
  let result = await attempt();
  // An event or scheduled result may already have reached the chat when the response is lost. Only a 429 is a clear rejection.
  if (delivery.retry === "transient" ? transient(delivery.failure) : delivery.failure === 429) {
    // A caller that stops waiting now must not take this for a refusal: the second attempt can still arrive.
    if (delivery.retry === "scheduled") delivery.failure = undefined;
    await setTimeout(await retryDelay(result.response, delivery.channel));
    // requestSlack's deadline includes Retry-After. Once the retry starts, a timeout is ambiguous.
    if (delivery.channel === "slack" && delivery.retry === "rate-limit" && !delivery.sentParts && init?.signal?.aborted) {
      throw new SlackRateLimited("Slack rate limited the final reply.");
    }
    delivery.retries++;
    result = await attempt();
    // Eve's Slack transport retries HTTP 429 itself. Stop after our one retry, keeping the failure for the notice.
    if (delivery.channel === "slack" && result.response?.status === 429) {
      await result.response.body?.cancel();
      throw new SlackRateLimited("Slack rate limited the final reply.");
    }
  }
  if (result.response) {
    // These adapters send each text chunk as one HTTP message. Slack also uses HTTP 200 for API errors.
    if (result.response.ok && (delivery.channel === "whatsapp" || delivery.channel === "telegram")) delivery.sentParts++;
    return result.response;
  }
  throw result.error;
};

function isReplyRequest(channel: Channel, input: Parameters<typeof fetch>[0], init: RequestInit | undefined) {
  if (init?.method !== "POST") return false;
  const { pathname, hostname } = new URL(input instanceof Request ? input.url : input);
  if (channel === "whatsapp") return pathname.endsWith("/messages");
  if (channel === "telegram") return pathname.endsWith("/sendMessage");
  return pathname.endsWith("/chat.postMessage") || pathname.endsWith("/files.getUploadURLExternal") ||
    pathname.endsWith("/files.completeUploadExternal") || hostname === "files.slack.com";
}

async function retryDelay(response: Response | undefined, channel: Channel) {
  const header = response?.headers.get("retry-after")?.trim();
  let milliseconds = header ? Number(header) * 1_000 : NaN;
  if (header && Number.isNaN(milliseconds)) milliseconds = Date.parse(header) - Date.now();
  if (Number.isNaN(milliseconds) && channel === "telegram" && response?.status === 429) {
    const body = await response.json().catch(() => null);
    if (typeof body?.parameters?.retry_after === "number") milliseconds = body.parameters.retry_after * 1_000;
  } else {
    void response?.body?.cancel().catch(() => {});
  }
  return Number.isNaN(milliseconds) ? 500 : Math.min(3_000, Math.max(0, milliseconds));
}
