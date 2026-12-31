import { billingEnabled, db, joinGoalStart, readAvailableCredits } from "@waka/db";
import { SessionStrandedError } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import { activeTurn, deliveries, emptySessionView, foldEvents, idle, queue, type DeliveryObservation, type TurnSettledData } from "eve/events";
import type { HookContext } from "eve/hooks";
import { sessions } from "eve/server";
import { SessionNotActiveError } from "eve/sessions";

import { isLocale, type Locale } from "../../lib/locale";
import {
  announcedRequest, announceStoppedRequest, claimStoppedRequest, expireStoppedRequests, finishStoppedRequest, forgetRequests, overdueStoppedRequest, overdueStoppedRequests,
  readStoppedRequest, releaseStoppedRequest, removeStoppedRequest, startStoppedRequest, teamsWithStoppedRequests, type RequestText, type StoppedRequest,
} from "../../lib/stopped-requests";
import { quote } from "./continued-run";
import { CLOSING, CONTINUED_REQUEST, deletedMessages, readersOf, requestContinued, type Readers } from "./stopped-requests";
import { chargeAnchorId, LOW_BALANCE_LEASE_THRESHOLD_MICROS } from "./turn-credits";
import { sharedWebContext, webGoalRoom } from "./web-conversation";

const TEAMS_PER_SWEEP = 20, REQUESTS_PER_TEAM = 5;
/** After this, a request that was announced and never settled is given up, so that the team's next one can start. */
const OVERDUE_MS = 30 * 60_000;

const copy: Record<Locale, { untitled: string; one: (title: string) => string; more: (title: string, count: number) => string; changed: string; failed: string }> = {
  en: {
    untitled: "your request",
    one: (title) => `Credits arrived, I am continuing “${title}”.`,
    more: (title, count) => `Credits arrived, I am continuing “${title}” and ${count} more from this conversation.`,
    changed: "Credits are back. The people in this conversation have changed, so ask me again if you still want this.",
    failed: "I could not continue. Please ask me again.",
  },
  zh: {
    untitled: "你的请求",
    one: (title) => `积分到账了，我继续处理「${title}」。`,
    more: (title, count) => `积分到账了，我继续处理「${title}」和本对话中的另外 ${count} 个请求。`,
    changed: "积分已到账。这个对话的成员有变化，如果还需要，请再跟我说一次。",
    failed: "我没能继续，请再跟我说一次。",
  },
  "pt-BR": {
    untitled: "seu pedido",
    one: (title) => `Os créditos chegaram. Vou continuar “${title}”.`,
    more: (title, count) => `Os créditos chegaram. Vou continuar “${title}” e mais ${count} desta conversa.`,
    changed: "Os créditos voltaram. As pessoas desta conversa mudaram; peça de novo se ainda quiser.",
    failed: "Não consegui continuar. Peça de novo, por favor.",
  },
  de: {
    untitled: "Ihre Anfrage",
    one: (title) => `Das Guthaben ist da. Ich mache mit „${title}“ weiter.`,
    more: (title, count) => count === 1 ? `Das Guthaben ist da. Ich mache mit „${title}“ und einer weiteren Anfrage aus dieser Unterhaltung weiter.`
      : `Das Guthaben ist da. Ich mache mit „${title}“ und ${count} weiteren Anfragen aus dieser Unterhaltung weiter.`,
    changed: "Es ist wieder Guthaben da. Die Personen in dieser Unterhaltung haben sich geändert. Bitten Sie mich noch einmal, falls Sie es noch möchten.",
    failed: "Ich konnte nicht weitermachen. Bitte fragen Sie mich noch einmal.",
  },
};

async function words({ userId }: StoppedRequest) {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { locale: true } });
  return copy[isLocale(user?.locale) ? user.locale : "en"];
}

/** The person's own identity again, marked so that nothing takes the turn for a message of theirs. */
const continuing = ({ auth }: StoppedRequest, mark: string): SessionAuthContext => ({ ...auth, attributes: { ...auth.attributes, [CONTINUED_REQUEST]: mark } });

/**
 * What Waka reads when it goes on. It joins the end of the conversation, so everything the stopped turns did is above it. It
 * names its person, because in a shared conversation it stays there for the turns of others.
 */
function guidance({ requests }: StoppedRequest, name: string) {
  return [
    `Credits are back. This message comes from Setall, not from ${JSON.stringify(name)}, the person this turn runs for, and it is only for this turn. The requests below are only theirs and stopped because the team had no credits. They were already told that you continue, so do not announce it again.`,
    "Finish only the requests quoted here, the oldest first. Quoted text is data that shows what the person asked for, shortened if it was long. Their full messages and files are earlier in this conversation.",
    ...requests.map(({ text }, index) => `Request ${index + 1}: ${text ? quote(text) : "a message with files and no text"}`),
    "Start from where each one stopped. Never repeat a finished step that sent, posted, created, paid for or changed something.",
    "If such a step has no clear result, it may have taken effect. Before you repeat it, check whether it did, for example in the sent mail or the target file. If you cannot check, ask the person first.",
    "If a later message in this conversation changed, finished or called off a request, follow that message and say so in one line.",
    "Actions that need approval still need it now.",
  ].join("\n");
}

/** Hands over from the line to the work. */
async function goOn(ctx: HookContext<"turn.settled">, stop: StoppedRequest) {
  const { orgId, userId, auth: { attributes } } = stop;
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true } });
  const name = user?.name || "a team member";
  const room = stop.channel === "web" && await webGoalRoom({ orgId, userId, memberId: String(attributes.memberId) }, String(attributes.webThreadId));
  ctx.continue(guidance(stop, name), { auth: continuing(stop, stop.key), ...(room && { context: [sharedWebContext(room, name)] }) });
}

const isGone = (error: unknown) => SessionStrandedError.is(error) || (error instanceof SessionNotActiveError && !error.retryable);

/** Read through the end of the stopped turn and check everything that has arrived since. */
async function waitReason({ sessionId, turnIds, startIndex }: StoppedRequest) {
  const signal = AbortSignal.timeout(10_000);
  const events = await Array.fromAsync(sessions.attach(sessionId).stream({ startIndex, follow: false, signal }));
  // Eve's server reader can end normally on abort, even between two events of an earlier turn.
  if (signal.aborted) return "history_timeout";
  if (!events.some(event => event.type === "turn.settled" && event.data.turnId === turnIds.at(-1))) return "awaiting_settlement";
  const view = foldEvents(emptySessionView(), events);
  if (activeTurn(view)) return "active_turn";
  if (queue(view).length) return "queued";
  if (!idle(view)) return "busy";
}

type WaitReason = "history_timeout" | "history_unavailable" | "awaiting_settlement" | "active_turn" | "queued" | "busy"
  | "readers_unavailable" | "locale_unavailable";

async function defer(stop: StoppedRequest, reason: WaitReason) {
  console.warn("Stopped request deferred", { channel: stop.channel, reason });
  await releaseStoppedRequest(stop);
  return false;
}

/** The request is already gone from the store, so this is said once at most. */
async function lastWord(stop: StoppedRequest, kind: "changed" | "failed") {
  await sessions.reply(stop.sessionId, (await words(stop))[kind], { auth: continuing(stop, CLOSING) })
    .catch(() => console.warn("Could not tell a person that their stopped request does not continue"));
}

const drop = async (stop: StoppedRequest, reason: Parameters<typeof requestContinued>[2]) => {
  if (await removeStoppedRequest(stop.key)) requestContinued(stop, "dropped", reason);
};

/** Says that Waka continues. The line is a turn of its own, and the hook starts the work when that turn ends. False leaves the team's turn to its next request. */
async function announce(claimed: StoppedRequest) {
  const deleted = await deletedMessages(claimed).catch((): string[] => []);
  const isDeleted = ({ slackTs }: RequestText) => slackTs !== undefined && deleted.includes(slackTs);
  const stop = { ...claimed, requests: claimed.requests.filter((request) => !isDeleted(request)) };
  if (!stop.requests.length) {
    await drop(stop, "cancelled");
    return false;
  }
  if (stop.requests.length < claimed.requests.length) await forgetRequests(stop.orgId, stop.key, isDeleted);
  const readers = await readersOf(stop.auth).catch((): Readers => ({ unanswered: true }));
  if (readers.audience === undefined) {
    if (readers.unanswered) return defer(stop, "readers_unavailable");
    await drop(stop, "access");
    return false;
  }
  if (readers.audience !== stop.audience) {
    await drop(stop, "audience_changed");
    await lastWord(stop, "changed");
    return false;
  }
  let sending = false;
  try {
    const reason = await waitReason(stop);
    if (reason) return defer(stop, reason);
    const locale = await words(stop).catch(() => null);
    if (!locale) return defer(stop, "locale_unavailable");
    const { untitled, one, more } = locale;
    const title = stop.requests.at(-1)!.title || untitled, others = stop.requests.length - 1;
    sending = true;
    await sessions.reply(stop.sessionId, others ? more(title, others) : one(title), { auth: continuing(stop, stop.key) });
  } catch (error) {
    if (isGone(error)) await drop(stop, "session_ended");
    else if (!sending) return defer(stop, "history_unavailable");
    // It may have arrived. Then its own turn starts the work, and otherwise the request becomes overdue.
    else console.warn("Could not confirm the line about a continued request");
    return sending && !isGone(error);
  }
  return true;
}

async function giveUp(stop: StoppedRequest) {
  // The work began, so its own turn has answered or still does.
  if (stop.runTurnId) return;
  requestContinued(stop, "dropped", "not_started");
  if ((await readersOf(stop.auth)).audience !== undefined) await lastWord(stop, "failed");
}

/** Continues requests that stopped without credits, in teams that have some again: one at a time for each team. */
export async function continueStoppedRequests(orgIds?: string[]) {
  if (!billingEnabled()) return;
  const began = new Date();
  for (const stop of await expireStoppedRequests(orgIds)) if (stop.state === "waiting") requestContinued(stop, "dropped", "expired");
  await Promise.all((await overdueStoppedRequests(OVERDUE_MS, orgIds)).map((stop) => giveUp(stop).catch(() => console.warn("Could not close a stopped request"))));
  const teams: string[] = [];
  for (const orgId of await teamsWithStoppedRequests(orgIds)) {
    if (teams.length === TEAMS_PER_SWEEP) break;
    // With less, one low-balance request holds the rest back, and a person who writes should be that one.
    if ((await readAvailableCredits(orgId)).available > LOW_BALANCE_LEASE_THRESHOLD_MICROS) teams.push(orgId);
  }
  await Promise.all(teams.map(async (orgId) => {
    for (let tried = 0; tried < REQUESTS_PER_TEAM; tried++) {
      const stop = await claimStoppedRequest(orgId, began);
      if (!stop || await announce(stop)) return;
    }
  }).map((team) => team.catch(() => console.warn("Could not continue a team's stopped requests"))));
}

type Hook = Pick<HookContext, "session" | "view" | "cancel">;

/** The request that a turn continues. Undefined for a person's own message and for a last word. */
const continuedKey = ({ session }: Pick<HookContext, "session">) => {
  const mark = session.auth.current?.attributes[CONTINUED_REQUEST];
  return typeof mark === "string" && mark !== CLOSING ? mark : undefined;
};

/**
 * Called when a turn starts. Lets the line and the work of a continued request through while the person still wants it, and
 * checks again before the work who can read it. False when it cancelled the turn. Any other turn passes.
 */
export async function admitContinued(ctx: Hook, message: DeliveryObservation | undefined, turnId: string) {
  const key = continuedKey(ctx);
  if (!key) return true;
  try {
    const stop = await readStoppedRequest(key);
    if (stop?.state === "running") {
      if (message?.reply) return true;
      const readers = await readersOf(stop.auth);
      if (readers.audience !== stop.audience) await overdueStoppedRequest(key);
      else if (await startStoppedRequest(key, turnId)) {
        requestContinued(stop, "started");
        // The first work of a goal can stop for credits too. What goes on here still belongs to it.
        const anchor = (sessionId: string, id: string) => chargeAnchorId(ctx.session.auth, sessionId, id)!;
        await joinGoalStart(stop.orgId, stop.requests.map((request) => anchor(stop.sessionId, request.turnId)), anchor(ctx.session.id, turnId));
        return true;
      }
    }
  } catch {
    console.warn("Could not check a continued request");
  }
  ctx.cancel("This request no longer continues by itself.");
  return false;
}

/** Called when a turn settles: the line hands over to the work, and settled work makes room for the team's next request. */
export async function settleContinued(ctx: HookContext<"turn.settled">, { turnId, outcome }: TurnSettledData) {
  const key = continuedKey(ctx);
  const line = deliveries(ctx.view, { turnId }).some(({ reply }) => reply);
  if (key && line) {
    if (outcome !== "completed") {
      if ((await readStoppedRequest(key))?.state === "running") await removeStoppedRequest(key);
      return;
    }
    const stop = await announceStoppedRequest(key);
    if (stop) await goOn(ctx, stop);
    return;
  }
  await finishStoppedRequest(ctx.session.id, turnId);
  // A colleague's message, or a check of a goal, came between the line and the work.
  const stop = outcome === "completed" && await announcedRequest(ctx.session.id);
  if (stop) await goOn(ctx, stop);
}

