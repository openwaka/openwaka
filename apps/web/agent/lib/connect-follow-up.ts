import { SessionStrandedError, type RouteHandlerArgs } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import { SessionNotActiveError } from "eve/sessions";

import type { ConnectOrigin } from "../../lib/connect-origin";
import type { Locale } from "../../lib/locale";
import { chatAudience, verifiedInteractiveChat } from "./chat-audience";
import { signInTarget } from "./connector-sign-in";
import { CONTINUED_RUN } from "./continued-run";
import { sharedWebContext, webGoalRoom } from "./web-conversation";
import { webMemberById } from "./web-member";

type Session = Pick<ReturnType<RouteHandlerArgs<unknown>["attachSession"]>, "send" | "reply" | "stream">;

/** What the asking turn's sender carried for that one message: a clicked card, a followed thread, a picked model, who could read it. */
const ONE_MESSAGE = new Set([
  "webMessageId", "webDeviceId", "webAudience", "webIntroduction", "webAnswers", "webModelCommand", "webGoalRequest", "webGoalAnswer",
  "slackModelCommand", "slackFollow", "teamsFollow", "continuesRun", CONTINUED_RUN,
  "nextStepActionToken", "nextStepActionOrgId", "nextStepActionMemberId",
]);
const oneMessage = (key: string) => ONE_MESSAGE.has(key) || /^(?:always|batch|budget)[A-Z]/.test(key);

const NOTE = "Note from Setall, not written by the person:";
const RULES = "Never repeat a step that was already done, and never name the account: others may read this chat. Write in the language of this conversation.";

/** What the model reads. It decides from the conversation whether the earlier request still stands. */
function notice({ name, then }: ConnectOrigin) {
  const settled = "If they dropped that request or it is already done, only say in one sentence that it is connected.";
  return then === "ask"
    ? `${NOTE} ${name} is connected now. They wrote something else before the sign-in finished, so the request that needed it was left. ` +
      `If that request still stands, say in one sentence that ${name} is connected and ask with ask_question whether to go on with it, with one option to continue and one to leave it. ` +
      `Do nothing else for it until they answer. ${settled} ${RULES}`
    : `${NOTE} the setup of ${name} is finished and its tools are available from now on. ` +
      `Say so in one sentence, then go on with the request that needed it. ${settled} ${RULES}`;
}

const REPLY: Record<Locale, (name: string) => string> = {
  en: (name) => `✅ ${name} is connected. Reply “continue” and I'll go on with your earlier request.`,
  zh: (name) => `✅ ${name} 已连接。回复「继续」，我就接着处理你之前的请求。`,
  "pt-BR": (name) => `✅ ${name} está conectado. Responda “continuar” e eu sigo com o seu pedido anterior.`,
  de: (name) => `✅ ${name} ist verbunden. Antworten Sie „weiter“, dann mache ich mit Ihrer früheren Anfrage weiter.`,
};

/**
 * Whether a turn is busy with something else. A turn that only waits for this same sign-in is not: that sign-in is no
 * longer needed, and a message takes its place.
 */
async function busy(session: Pick<Session, "stream">, signIn: string | undefined) {
  let running = false;
  const open = new Map<string, boolean>(), signal = AbortSignal.timeout(10_000);
  for await (const { type, data } of session.stream({ follow: false, signal })) {
    if (type === "turn.started") running = true;
    else if (type === "turn.settled" || type === "session.ended") {
      running = false;
      open.clear();
    } else if (type === "interaction.opened") open.set(data.interactionId, !!signIn && signInTarget(data.request.signIn?.name ?? "") === signIn);
    else if (type === "interaction.settled") open.delete(data.interactionId);
  }
  // Eve ends the stream without an error when the time is up. An approval may be in the part that was not read.
  return signal.aborted || (running && !(open.size && [...open.values()].every(Boolean)));
}

/** Who reads a goal's conversation now. It may have been shared, or no longer be, since the sign-in was asked for. */
async function goalReaders({ authenticator, attributes: { webThreadId, memberId, webShare } }: SessionAuthContext) {
  if (authenticator !== "waka-web" || typeof webThreadId !== "string" || typeof memberId !== "string") return null;
  const member = await webMemberById(memberId), room = member && await webGoalRoom(member, webThreadId);
  if (room?.share === null || room?.share?.id !== webShare) return false;
  return room && { audience: room.audience, context: [sharedWebContext(room, member.name)] };
}

/** Tell the chat that asked. False when it is gone, or no longer private to the team. Throws when that could not be found out. */
export async function followUpConnection(origin: ConnectOrigin, attachSession: (id: string) => Session, idempotencyKey: string): Promise<boolean> {
  const attributes = Object.fromEntries(Object.entries(origin.auth.attributes).filter(([key]) => !oneMessage(key)));
  const readers = await goalReaders(origin.auth);
  if (readers === false) return false;
  const auth: SessionAuthContext = { ...origin.auth, attributes: { ...attributes, ...(readers && { webAudience: readers.audience }) } };
  const member = { current: auth };
  let unanswered = false;
  const chat = await verifiedInteractiveChat({ id: origin.sessionId, auth: member }, undefined, async () => {
    const room = await chatAudience(member);
    unanswered = !!room.unanswered;
    return room;
  });
  if (unanswered) throw new Error("Nobody could check who is in this chat");
  if (!chat) return false;
  const session = attachSession(origin.sessionId);
  try {
    // Even a queued message from this person withdraws an approval that the running turn waits on. A reply waits its turn.
    if (await busy(session, origin.signIn)) await session.reply(REPLY[origin.locale](origin.name), { auth, idempotencyKey });
    else await session.send(notice(origin), { auth, ...(readers && { context: readers.context }), turnPolicy: "queue", idempotencyKey });
    return true;
  } catch (error) {
    if (SessionNotActiveError.is(error) || SessionStrandedError.is(error)) return false;
    throw error;
  }
}
