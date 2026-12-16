import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import type { Locale } from "../../lib/locale";

const link = "https://openwaka.com/channels?connect=discord-link";

export const DISCORD_REFUSAL = {
  paused: {
    en: "An admin paused Waka in external Discord channels.",
    zh: "管理员已暂停在外部 Discord 频道使用 Waka。",
    "pt-BR": "Um administrador pausou a Waka nos canais externos do Discord.",
    de: "Ein Admin hat Waka in externen Discord-Kanälen pausiert.",
  },
  membersOnly: {
    en: `Only team members can use Waka here. Link your Discord account at ${link}`,
    zh: `此频道仅限团队成员使用 Waka。请先绑定 Discord 账号 ${link}`,
    "pt-BR": `Só membros da equipe podem usar a Waka aqui. Vincule sua conta do Discord em ${link}`,
    de: `Hier können nur Teammitglieder Waka nutzen. Verknüpfen Sie Ihr Discord-Konto unter ${link}`,
  },
  dmUnlinked: {
    en: `Link your Discord account to chat with Waka here. ${link}`,
    zh: `请先绑定 Discord 账号，再私聊 Waka。${link}`,
    "pt-BR": `Vincule sua conta do Discord para conversar com a Waka. ${link}`,
    de: `Verknüpfen Sie Ihr Discord-Konto, um mit Waka zu chatten. ${link}`,
  },
  roleRequired: {
    en: "You need an eligible Discord role to use Waka here.",
    zh: "你需要指定的 Discord 身份组才能在此使用 Waka。",
    "pt-BR": "Você precisa de um cargo autorizado no Discord para usar a Waka aqui.",
    de: "Sie benötigen hier eine zugelassene Discord-Rolle für Waka.",
  },
  quotaExceeded: {
    en: "This team has reached its daily limit for external requests. It resets at midnight UTC.",
    zh: "团队今天的外部提问额度已用完，将于 UTC 零点重置。",
    "pt-BR": "O limite diário de solicitações externas da equipe foi atingido. Ele é renovado à meia-noite UTC.",
    de: "Das Tageslimit für externe Anfragen ist erreicht. Es wird um Mitternacht UTC zurückgesetzt.",
  },
} satisfies Record<string, Record<Locale, string>>;

export async function claimPublicDiscordRefusal(orgId: string, channelId: string, messageOrThreadKey: string) {
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${"openwaka:discord-refusal:" + orgId}, ${channelId + ":" + messageOrThreadKey}, '1', now() + interval '10 minutes')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET expires_at = EXCLUDED.expires_at, updated_at = now()
    WHERE chat_state_cache.expires_at <= now()
    RETURNING 1
  `, "objects");
  return rows.length > 0;
}
