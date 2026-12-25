import { SessionStrandedError, type RouteHandlerArgs } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import { SessionNotActiveError } from "eve/sessions";

import type { ConnectOrigin } from "../../lib/connect-origin";
import type { Locale } from "../../lib/locale";
import { chatAudience, verifiedInteractiveChat } from "./chat-audience";
import { CONTINUED_RUN } from "./continued-run";

type Session = Pick<ReturnType<RouteHandlerArgs<unknown>["attachSession"]>, "send" | "reply" | "stream">;

/** What the asking turn's sender carried for that one message: a clicked card, a followed thread, a picked model. */
const ONE_MESSAGE = new Set(["webMessageId", "webIntroduction", "webAnswers", "slackModelCommand", "slackFollow", "teamsFollow", "continuesRun", CONTINUED_RUN]);
const oneMessage = (key: string) => ONE_MESSAGE.has(key) || /^(?:always|batch|budget)[A-Z]/.test(key);

const NOTE = "Note from Waka, not written by the person:";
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

async function turnRunning(session: Pick<Session, "stream">) {
  let running = false;
  for await (const { type } of session.stream({ follow: false, signal: AbortSignal.timeout(10_000) })) {
    if (type === "turn.started") running = true;
    else if (type === "turn.settled" || type === "session.ended") running = false;
  }
  return running;
}

/** Tell the chat that asked. False when it is gone, or no longer private to the team. */
export async function followUpConnection(origin: ConnectOrigin, attachSession: (id: string) => Session): Promise<boolean> {
  const attributes = Object.fromEntries(Object.entries(origin.auth.attributes).filter(([key]) => !oneMessage(key)));
  const auth: SessionAuthContext = { ...origin.auth, attributes };
  const member = { current: auth };
  if (!await verifiedInteractiveChat({ id: origin.sessionId, auth: member }, undefined, () => chatAudience(member))) return false;
  const session = attachSession(origin.sessionId);
  try {
    // Even a queued message from this person withdraws an approval that the running turn waits on. A reply waits its turn.
    if (await turnRunning(session)) await session.reply(REPLY[origin.locale](origin.name), { auth });
    else await session.send(notice(origin), { auth, turnPolicy: "queue" });
    return true;
  } catch (error) {
    if (SessionNotActiveError.is(error) || SessionStrandedError.is(error)) return false;
    throw error;
  }
}
