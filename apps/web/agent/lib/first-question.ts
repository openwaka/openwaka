import { createHash, randomBytes } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, like, lte, sql } from "drizzle-orm";

import type { Locale } from "../../lib/locale";
import type { WelcomeRecipient } from "./channel-welcome";
import { linkedWelcome, memberLocale, teamName } from "./chat-link-copy";
import { activeConnectedSummary, emptyConnectedSummary } from "./connected-summary";

/**
 * The last question someone asked in a one-to-one chat before they linked it. Waka keeps its text for one hour, sealed.
 * Once the chat is linked, Waka shows the question and asks. Only a yes starts a turn, with exactly the text shown.
 */
type ChatApp = "telegram" | "whatsapp" | "imessage";

const cache = tables.chatStateCache;
const PREFIX = "openwaka:first-question";
const KEEP_MINUTES = 60;
const MAX_CHARS = 500;

/**
 * `sealed` is null for a message that was not kept: it had a file or was too long. `offer` is there once Waka asks. Its
 * `at` is when the chat app had accepted the offer. Until then nobody can have read it.
 */
type State = { sealed: string | null; offer?: { id: string; memberId: string; at?: string } };
type Row = { key: string; value: string; state: State };

const copy: Record<Locale, {
  offer: (team: string, question: string) => string;
  yes: string; no: string; hint: string; declined: string; used: string; lost: string;
}> = {
  en: {
    offer: (team, question) => `Linked to ${team}. You wrote: "${question}". Shall I go on with it now?`,
    yes: "Do it now",
    no: "Not now",
    hint: "Reply YES to do it now, or NO to skip it.",
    declined: "Okay. Send me a message whenever you need something.",
    used: "That question was already answered or is no longer saved. If you still need it, please send it again.",
    lost: "I couldn't keep your last message because it had a file or was too long. Please send it again.",
  },
  zh: {
    offer: (team, question) => `已关联「${team}」。你刚才说「${question}」，现在接着处理吗？`,
    yes: "现在就做",
    no: "先不用",
    hint: "回复“是”现在就做，回复“否”跳过。",
    declined: "好的，有需要随时发消息给我。",
    used: "这个问题已经处理过，或者不再保存了。如果还需要，请重新发一次。",
    lost: "你上一条消息带有文件或太长，没有保存，请重新发一次。",
  },
  "pt-BR": {
    offer: (team, question) => `Vinculado à equipe ${team}. Você escreveu: “${question}”. Posso continuar com isso agora?`,
    yes: "Fazer agora",
    no: "Agora não",
    hint: "Responda SIM para fazer agora ou NÃO para pular.",
    declined: "Tudo bem. É só mandar uma mensagem quando precisar.",
    used: "Essa pergunta já foi respondida ou não está mais salva. Se ainda precisar, envie de novo.",
    lost: "Não consegui guardar sua última mensagem porque ela tinha um arquivo ou era longa demais. Envie de novo, por favor.",
  },
  de: {
    offer: (team, question) => `Mit dem Team ${team} verknüpft. Sie haben geschrieben: „${question}“. Soll ich jetzt damit weitermachen?`,
    yes: "Jetzt erledigen",
    no: "Nicht jetzt",
    hint: "Antworten Sie JA, um es jetzt zu erledigen, oder NEIN, um es zu überspringen.",
    declined: "In Ordnung. Schreiben Sie mir, wenn Sie etwas brauchen.",
    used: "Diese Frage wurde schon beantwortet oder ist nicht mehr gespeichert. Wenn Sie sie noch brauchen, senden Sie sie bitte noch einmal.",
    lost: "Ihre letzte Nachricht konnte ich nicht behalten, weil sie eine Datei enthielt oder zu lang war. Bitte senden Sie sie noch einmal.",
  },
};

const plain = (text: string) => text.normalize("NFC").toLowerCase().replace(/[,，]/g, "").replace(/\s+/g, " ").trim().replace(/\s*[.!。！]+$/, "");
const labels = (key: "yes" | "no") => Object.values(copy).map((texts) => plain(texts[key]));
const YES = new Set(["yes", "y", "sim", "s", "ja", "j", "是", "好", "确认", "ok", "okay", "sure", "好的", "可以", "是的",
  "yes please", "sim por favor", "ja bitte", "yeah", "yep", "go ahead", "claro", "pode", "pode sim", "gerne", "ja gerne", "继续", "嗯", "行",
  ...labels("yes")]);
const NO = new Set(["no", "n", "não", "nao", "nein", "否", "不", "取消", "no thanks", ...labels("no")]);

/** A greeting or thanks on its own. */
const SMALL_TALK = new Set(["hi", "hello", "hey", "hi there", "hello there", "hey there", "good morning", "good afternoon", "good evening",
  "are you there", "thanks", "thank you", "thx", "你好", "您好", "你好呀", "嗨", "哈喽", "在吗", "在么", "在不在", "早", "早上好", "下午好", "晚上好",
  "谢谢", "谢谢你", "多谢", "oi", "olá", "ola", "bom dia", "boa tarde", "boa noite", "tudo bem", "oi tudo bem", "olá tudo bem", "obrigado", "obrigada", "valeu",
  "hallo", "guten morgen", "guten tag", "guten abend", "moin", "danke", "danke schön", "vielen dank"]);
const isSmallTalk = (text: string) => SMALL_TALK.has(plain(text).replace(/[^\p{L}\p{N}]+$/u, "").replace(/\s*waka$/, ""));

/** True for a yes, false for a no, and null when the whole message is neither. */
function answerIn(text: string): boolean | null {
  const reply = plain(text);
  return YES.has(reply) ? true : NO.has(reply) ? false : null;
}

const keyOf = (channel: ChatApp, sender: string) => createHash("sha256").update(JSON.stringify([channel, sender])).digest("hex");
const at = (key: string) => and(eq(cache.keyPrefix, PREFIX), eq(cache.cacheKey, key));
// Another request may have answered, replaced or offered the question since it was read. That request wins. An offer keeps
// its random ID when its `at` is added, so a press at that moment still counts.
const unchanged = (row: Row) => and(at(row.key), row.state.offer ? like(cache.value, `%${row.state.offer.id}%`) : eq(cache.value, row.value));

async function read(channel: ChatApp, sender: string): Promise<Row | null> {
  const key = keyOf(channel, sender);
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(at(key), gt(cache.expiresAt, sql`now()`)));
  return row ? { key, value: row.value, state: JSON.parse(row.value) as State } : null;
}

async function remove(row: Row) {
  return (await db.delete(cache).where(unchanged(row)).returning({ key: cache.cacheKey })).length > 0;
}

/**
 * Keeps what an unlinked sender wrote, in place of their earlier question. A bare yes or no, a greeting or thanks on its
 * own, or text without a letter asks nothing and leaves the earlier question. Callers leave out link codes and commands. Never throws: the sign-in
 * reply matters more.
 */
export async function keepFirstQuestion(channel: ChatApp, sender: string, text: string, hasFiles: boolean) {
  const question = text.trim();
  if (!hasFiles && (!/\p{L}/u.test(question) || answerIn(question) !== null || isSmallTalk(question))) return;
  try {
    const value = JSON.stringify({ sealed: hasFiles || question.length > MAX_CHARS ? null : sealChannelSecret(question) } satisfies State);
    const expiresAt = sql`now() + make_interval(mins => ${KEEP_MINUTES})`;
    await db.insert(cache).values({ keyPrefix: PREFIX, cacheKey: keyOf(channel, sender), value, expiresAt })
      .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { value, expiresAt } });
  } catch {
    console.warn("Could not keep a question asked before linking");
  }
}

export type FirstQuestionOffer = { id: string; sender: string; text: string; yes: string; no: string; hint: string };

/**
 * The question to ask a sender who just linked. An earlier offer stops working. "lost" when their last message was not
 * kept, and null when there is nothing to offer. Offering does not keep the question any longer. Call
 * `firstQuestionOffered` once it is sent.
 */
export async function offerFirstQuestion(
  channel: ChatApp, sender: string, { memberId, team, locale }: { memberId: string; team: string; locale: Locale },
): Promise<FirstQuestionOffer | "lost" | null> {
  try {
    const row = await read(channel, sender);
    if (!row) return null;
    const { sealed } = row.state;
    if (sealed === null) return await remove(row) ? "lost" : null;
    const { offer, yes, no, hint } = copy[locale];
    const text = offer(teamName(team), openChannelSecret(sealed));
    const id = randomBytes(8).toString("hex");
    const value = JSON.stringify({ sealed, offer: { id, memberId } } satisfies State);
    const offered = await db.update(cache).set({ value }).where(unchanged(row)).returning({ key: cache.cacheKey });
    return offered.length ? { id, sender, text, yes, no, hint } : null;
  } catch {
    console.warn("Could not offer a question asked before linking");
    return null;
  }
}

/** The chat app accepted this offer: from now on a typed yes or no can answer it. Never throws, because the offer is out. */
export async function firstQuestionOffered(channel: ChatApp, { id, sender }: Pick<FirstQuestionOffer, "id" | "sender">) {
  const now = JSON.stringify(new Date().toISOString());
  try {
    await db.update(cache).set({ value: sql`jsonb_set(${cache.value}::jsonb, '{offer,at}', ${now}::jsonb)::text` })
      .where(and(at(keyOf(channel, sender)), like(cache.value, `%${id}%`)));
  } catch {
    console.warn("Could not record that a question asked before linking was offered");
    await withdrawFirstQuestionOffer(channel, sender);
  }
}

/** Closes an open offer and keeps the question: the offer did not arrive, or the chat may be about to move to another team. */
export async function withdrawFirstQuestionOffer(channel: ChatApp, sender: string) {
  await db.update(cache).set({ value: sql`(${cache.value}::jsonb - 'offer')::text` }).where(at(keyOf(channel, sender)))
    .catch(() => console.warn("Could not withdraw a question asked before linking"));
}

/**
 * The message a chat app sends once a sender is linked: their question from before, or else the fixed welcome. `text`
 * stands on its own in an app without buttons.
 */
export async function linkedReply(
  channel: ChatApp, sender: string, linked: { memberId: string; userId: string; organizationId: string; organizationName: string },
  senderLocale: Locale, env = process.env,
): Promise<{ text: string; welcome: WelcomeRecipient; offer?: FirstQuestionOffer }> {
  const { memberId, userId, organizationId, organizationName: team } = linked;
  const welcome = { orgId: organizationId, userId };
  const locale = await memberLocale(linked) ?? senderLocale;
  const offer = await offerFirstQuestion(channel, sender, { memberId, team, locale });
  if (offer && offer !== "lost") return { text: `${offer.text}\n${offer.hint}`, welcome, offer };
  const connected = await activeConnectedSummary({ orgId: organizationId, userId, env }).catch(() => emptyConnectedSummary());
  const text = linkedWelcome[locale](team, connected);
  return { text: offer === "lost" ? `${text}\n${copy[locale].lost}` : text, welcome };
}

type Member = { memberId: string; userId: string; organizationId: string };
/** A typed message, with the time it was sent in milliseconds, or a pressed button of an offer. */
type Answer = { text: string; hasFiles: boolean; sentAt?: number } | { offerId: string; yes: boolean };

/**
 * What a linked sender's message or button press means for their saved question:
 * - `run`: start a turn with this text. The question is already deleted, so nothing runs it again. Say `failed` if the
 *   turn cannot start.
 * - `reply`: say this and start no turn. `used` marks a button whose question is gone.
 * - "early": a yes or no sent before the offer arrived. Ignore it.
 * - null: an ordinary message. Any message but a yes or no deletes the question.
 *
 * `member` is looked up only when needed, so an ordinary message costs one read.
 */
export async function takeFirstQuestion(
  channel: ChatApp, sender: string, { member: find, locale }: { member: () => Promise<Member | null>; locale: Locale }, answer: Answer,
): Promise<{ run: string; failed: string } | { reply: string; used: boolean } | "early" | null> {
  const press = "offerId" in answer;
  const row = await read(channel, sender);
  if (!row && !press) return null;
  const member = await find();
  if (!member) return null;
  const say = copy[await memberLocale(member) ?? locale];
  const gone = { reply: say.used, used: true };
  // An offer made to the member of another team is not this one's to answer.
  const offer = row?.state.offer?.memberId === member.memberId ? row.state.offer : undefined;
  if (press && offer?.id !== answer.offerId) return gone;
  const yes = press ? answer.yes : answer.hasFiles ? null : answerIn(answer.text);
  if (yes === null) {
    await remove(row!);
    return null;
  }
  if (!row || !offer) return null;
  if (!press) {
    if (!offer.at) return "early";
    // Telegram and WhatsApp report whole seconds.
    const unit = channel === "imessage" ? 1 : 1_000;
    if (answer.sentAt !== undefined && answer.sentAt < Math.floor(Date.parse(offer.at) / unit) * unit) return "early";
  }
  if (!await remove(row)) return gone;
  if (!yes) return { reply: say.declined, used: false };
  try {
    return { run: openChannelSecret(row.state.sealed!), failed: say.used };
  } catch {
    console.warn("Could not read a question asked before linking");
    return gone;
  }
}

/** Starts the turn for a taken question. It is no longer saved, so a sender whose turn cannot start is asked to send it again. */
export async function runFirstQuestion<T>({ failed }: { failed: string }, start: () => Promise<T>, post: (text: string) => Promise<unknown>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    await post(failed).catch(() => console.warn("Could not say that a saved question did not start"));
    throw error;
  }
}

/** Expired questions cannot be read. This deletes them, also of senders who never come back. */
export async function expireFirstQuestions() {
  await db.delete(cache).where(and(eq(cache.keyPrefix, PREFIX), lte(cache.expiresAt, sql`now()`)));
}
