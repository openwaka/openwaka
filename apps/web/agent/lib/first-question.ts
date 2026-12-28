import { createHash } from "node:crypto";
import { db, imessageBindCodeIn, openChannelSecret, sealChannelSecret, tables, whatsappBindCodeIn } from "@waka/db";
import { and, eq, gt, lte, sql } from "drizzle-orm";

import type { Locale } from "../../lib/locale";
import { postLinkReply, type WelcomeRecipient } from "./channel-welcome";
import { linkedWelcome, memberLocale, teamName } from "./chat-link-copy";
import { activeConnectedSummary, emptyConnectedSummary } from "./connected-summary";

const names = { telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage" };
type Channel = keyof typeof names;
const cache = tables.chatStateCache;
const prefix = "openwaka:first-question";
const keyOf = (channel: Channel, sender: string) => createHash("sha256").update(JSON.stringify([channel, sender])).digest("hex");

export function whatsappMoveCommand(text: string) {
  const command = text.trim().toUpperCase();
  if (["CONFIRM MOVE", "确认迁移", "CONFIRMAR"].includes(command)) return "confirm";
  if (["CANCEL MOVE", "取消迁移", "CANCELAR"].includes(command)) return "cancel";
  return null;
}

export async function keepFirstQuestion(
  channel: Channel, sender: string, text: string, hasFiles: boolean, options?: { keepExisting?: boolean },
) {
  const trimmed = text.trim();
  if (!trimmed && !hasFiles) return;
  if (channel === "telegram" && /^\/(?:start|confirm_move|cancel_move)(?:@[a-z0-9_]+)?(?:\s|$)/i.test(trimmed)) return;
  if (channel === "whatsapp" && (whatsappBindCodeIn(trimmed) || whatsappMoveCommand(trimmed))) return;
  if (channel === "imessage" && imessageBindCodeIn(trimmed)) return;
  try {
    // Even an unsavable message supersedes the previous request, unless a link confirmation is already waiting.
    const value = JSON.stringify({ sealed: hasFiles || trimmed.length > 4000 ? null : sealChannelSecret(trimmed) });
    const expiresAt = sql`now() + interval '1 hour'`;
    await db.insert(cache).values({ keyPrefix: prefix, cacheKey: keyOf(channel, sender), value, expiresAt })
      .onConflictDoUpdate({
        target: [cache.keyPrefix, cache.cacheKey],
        set: { value, expiresAt },
        ...(options?.keepExisting && { setWhere: lte(cache.expiresAt, sql`now()`) }),
      });
  } catch {
    console.warn("Could not keep a message before linking");
  }
}

export async function takeFirstQuestion(channel: Channel, sender: string): Promise<{ text: string } | "lost" | null> {
  try {
    const live = and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, keyOf(channel, sender)), gt(cache.expiresAt, sql`now()`));
    const [row] = await db.select({ value: cache.value }).from(cache).where(live);
    if (!row) return null;
    // A concurrent link or a newer message wins if the value has changed.
    const [claimed] = await db.delete(cache).where(and(live, eq(cache.value, row.value))).returning({ key: cache.cacheKey });
    if (!claimed) return null;
    const { sealed } = JSON.parse(row.value) as { sealed: string | null };
    return sealed === null ? "lost" : { text: openChannelSecret(sealed) };
  } catch {
    console.warn("Could not read a message after linking");
    return null;
  }
}

export async function expireFirstQuestions() {
  await db.delete(cache).where(and(eq(cache.keyPrefix, prefix), lte(cache.expiresAt, sql`now()`)));
}

function buildLinkedWakeContext(channel: Channel, team: string, locale: Locale) {
  return `The user just linked their ${names[channel]} chat to team ${JSON.stringify(teamName(team))}. They sent this message right before linking. Briefly confirm the link by team name in the conversation's language (fallback: ${locale}). Handle a request right away, using normal approvals or connection sign-ins as needed. For a greeting, thanks or small talk, simply welcome them and offer to help.`;
}

const notices = {
  en: {
    lost: "I couldn't keep your last message because it had a file or was too long. Please send it again.",
    failed: "Your account is linked, but I couldn't start working on your earlier message. Please send it again.",
  },
  zh: {
    lost: "你上一条消息带有文件或太长，没能保存，请重新发一次。",
    failed: "账号已关联，但我没能开始处理你刚才的消息，请重新发一次。",
  },
  "pt-BR": {
    lost: "Não consegui guardar sua última mensagem porque tinha um arquivo ou era longa demais. Envie de novo, por favor.",
    failed: "Sua conta está vinculada, mas não consegui começar a atender seu pedido anterior. Envie a mensagem de novo, por favor.",
  },
  de: {
    lost: "Ihre letzte Nachricht enthielt eine Datei oder war zu lang. Ich konnte sie deshalb nicht speichern. Bitte senden Sie sie erneut.",
    failed: "Ihr Konto ist verknüpft, aber ich konnte Ihre vorherige Nachricht nicht bearbeiten. Bitte senden Sie sie erneut.",
  },
};

export type LinkedTurn = { kind: "linked_turn"; text: string; context: string; welcome: WelcomeRecipient; fallback: string };

export async function afterLink(
  channel: Channel, sender: string, member: { userId: string; organizationId: string; organizationName: string },
  fallbackLocale: Locale, env?: NodeJS.ProcessEnv,
): Promise<LinkedTurn | { kind: "reply"; reason: "linked"; text: string; welcome: WelcomeRecipient }> {
  const welcome = { orgId: member.organizationId, userId: member.userId };
  const [language, connected] = await Promise.all([
    memberLocale(member),
    activeConnectedSummary({ ...welcome, env }).catch(() => emptyConnectedSummary()),
  ]);
  const locale = language ?? fallbackLocale;
  const greeting = linkedWelcome[locale](member.organizationName, connected);
  const saved = await takeFirstQuestion(channel, sender);
  if (!saved || saved === "lost") {
    return { kind: "reply", reason: "linked", welcome, text: saved ? greeting + "\n" + notices[locale].lost : greeting };
  }
  return {
    kind: "linked_turn", welcome, text: saved.text, context: buildLinkedWakeContext(channel, member.organizationName, locale),
    fallback: greeting + "\n" + notices[locale].failed,
  };
}

export async function startLinkedTurn<T>(channel: Channel, turn: LinkedTurn, send: () => Promise<T>, post: (text: string) => Promise<unknown>) {
  try {
    return await postLinkReply(channel, turn.welcome, send);
  } catch (error) {
    await post(turn.fallback).catch(() => console.warn("Could not send the link fallback"));
    throw error;
  }
}
