import { defineState } from "eve/context";
import { delivery, emptySessionView, foldEvents, reply, type SessionView } from "eve/events";
import type { HookEvent } from "eve/hooks";
import { sessions } from "eve/server";

import { postedChartTakeaway } from "./slack-chart-reply";
import type { DecisionMessage } from "./connector-decision";
import { COLLEAGUE_FIRST, MESSAGE_FIRST } from "./goal-auth";
import { messageText, nameWaka } from "./message-text";
import { typedCommand } from "./skill-command";

/** How many of the person's own last turns the check sees in an ordinary chat. */
const TURNS = 6;
/** The check shows the model no more characters than this, so nothing older needs to be kept. */
const MAX_CHARACTERS = 4000;

type Message = DecisionMessage & { at: string };
/** `check` marks a turn that a goal started by itself. */
type Turn = { id: string; check: boolean; messages: Message[] };
export type Heard = { people: Record<string, Turn[]>; answers: Record<string, string>; from?: string };

const NOTHING: Heard = { people: {}, answers: {} };

/** What each person wrote to Waka in this session and what Waka replied, for the check before an action. Eve's own view drops
 * older turns, and reading the recorded session takes longer than a check may. `from` is when this record began. */
export const heardState = defineState<Heard>("waka.heard", () => NOTHING);

function save(heard: Heard, userId: string, turnId: string, at: string, words: string[], { from = "owner", check = false }: { from?: DecisionMessage["from"]; check?: boolean } = {}): Heard {
  const known = heard.people[userId] ?? [];
  const messages = words.map(text => ({ from, text: Array.from(text).slice(-MAX_CHARACTERS).join(""), at }));
  let left = MAX_CHARACTERS;
  const turns = (known.some(({ id }) => id === turnId) ? known : [...known, { id: turnId, check, messages: [] }])
    .map(turn => turn.id === turnId ? { ...turn, messages: [...turn.messages, ...messages] } : turn)
    .toReversed().filter(turn => {
      const fits = left > 0;
      left -= turn.messages.reduce((sum, { text }) => sum + text.length, 0);
      return fits;
    }).reverse();
  return { ...heard, people: { ...heard.people, [userId]: turns } };
}

/** The person a delivery is from, and whether a goal sent it for them. Any other schedule's delivery is the wake instruction, never the owner. */
function sender(view: SessionView, deliveryId: string) {
  const { principal, source, reply: posted } = delivery(view, deliveryId) ?? {};
  if (principal?.type !== "user" || !source || !("channel" in source) || source.hook || posted) return;
  const check = !!principal.issuer?.startsWith("goal:");
  if (check || !source.scheduleId && !principal.issuer?.startsWith("scheduled:")) return { userId: principal.id, check };
}

export type HeardEvent = HookEvent<"session.started" | "turn.started" | "delivery.consumed" | "response.submitted" | "interaction.settled" | "turn.settled">;

/** Adds what one event says. `view` includes that event. */
export function listen(previous: Heard, event: HeardEvent, at: string, view: SessionView): Heard {
  const heard: Heard = { from: at, ...previous };
  if (event.type === "session.started") return { ...heard, from: new Date(0).toISOString() };
  if (event.type === "turn.started") {
    const { turnId, follows, cause } = event.data;
    const by = "deliveryId" in cause ? sender(view, cause.deliveryId) : undefined;
    const kept = follows === null ? { ...heard, people: {} } : heard;
    return by?.check ? save(kept, by.userId, turnId, at, [], { check: true }) : kept;
  }
  if (event.type === "delivery.consumed") {
    const by = sender(view, event.data.deliveryId), first = event.data.parts[0];
    if (!by || by.check || first?.kind !== "text" || first.text.startsWith("[Files attached in web chat]")) return heard;
    // A Slack delivery may include older messages from other speakers before the current content.
    const text = nameWaka(typedCommand(messageText([first])), [first]);
    if (!text || text.includes("<slack_message") || text.includes("They did not write this message and will not see it")) return heard;
    return save(heard, by.userId, event.data.turnId, at, [text]);
  }
  if (event.type === "response.submitted") {
    const by = sender(view, event.data.deliveryId);
    return by && !by.check ? { ...heard, answers: { ...heard.answers, [event.data.responseId]: by.userId } } : heard;
  }
  if (event.type === "interaction.settled") {
    const { cause, response } = event.data, turnId = event.scope?.turnId;
    if (!cause || !("responseId" in cause)) return heard;
    const { [cause.responseId]: userId, ...answers } = heard.answers;
    // The web channel can withdraw a question on the owner's behalf when a new message arrives.
    const text = typeof response?.text === "string" ? response.text.split("[Files attached in web chat]")[0].trim() : "";
    const answered = { ...heard, answers };
    return userId && turnId && text && text !== MESSAGE_FIRST && text !== COLLEAGUE_FIRST ? save(answered, userId, turnId, at, [typedCommand(text)]) : answered;
  }
  if (event.type !== "turn.settled") return heard;
  const { turnId } = event.data;
  const words = reply(view, turnId).flatMap(({ kind, value }) => kind === "text" && typeof value === "string" ? [value] : []);
  const takeaway = postedChartTakeaway(view, turnId);
  if (takeaway) words.push(takeaway);
  return Object.entries(heard.people).filter(([, turns]) => turns.some(({ id }) => id === turnId))
    .reduce((all, [userId]) => save(all, userId, turnId, at, words, { from: "waka" }), heard);
}

type RecordedEvent = Parameters<typeof foldEvents>[1][number];

/** A read that starts inside streamed text gives its first event no time, so it cannot tell when the record begins. */
export function replay(recorded: RecordedEvent[], start = NOTHING) {
  const events = recorded.filter(({ meta }) => Date.parse(meta.at) > 0);
  const view = foldEvents(emptySessionView(), events);
  return events.reduce((heard, event) => listen(heard, event as HeardEvent, event.meta.at, view), start);
}

/** The same from the last lines of the recorded session, for a workflow step, which cannot read Eve's state. */
export async function heardInStep(sessionId: string, signal: AbortSignal) {
  const events = await Array.fromAsync(sessions.attach(sessionId).stream({ startIndex: -500, follow: false, signal }));
  signal.throwIfAborted();
  return replay(events);
}

/** The person's last turns, or all since a goal was approved. Null when this record began later than that. */
export function wordsOf({ people, from }: Heard, userId: string, since?: Date): DecisionMessage[] | null {
  if (since && !(from && Date.parse(from) <= since.getTime())) return null;
  const turns = (people[userId] ?? []).map(turn => ({ ...turn, messages: turn.messages.filter(({ at }) => !since || Date.parse(at) > since.getTime()) }))
    .filter(({ check, messages }) => since && check || messages.some(({ from }) => from === "owner"));
  return turns.slice(since ? 0 : -TURNS).flatMap(({ messages }) => messages);
}
