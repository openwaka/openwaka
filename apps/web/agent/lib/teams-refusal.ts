import { createHash } from "node:crypto";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";

export const teamsRefusal = {
  en: "I can’t verify access to this team. Please ask a team admin.",
  zh: "我无法确认你有权使用这个团队，请联系团队管理员。",
  "pt-BR": "Não consegui confirmar seu acesso à equipe. Fale com um administrador.",
  de: "Ich konnte Ihren Teamzugriff nicht bestätigen. Wenden Sie sich an einen Teamadministrator.",
};

export async function claimTeamsRefusal(orgId: string, conversationId: string, root: string) {
  const key = orgId + ":" + JSON.stringify([conversationId, root]);
  const result = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES ('openwaka:teams-refusal', ${key}, '1', now() + interval '10 minutes')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET expires_at = excluded.expires_at
    WHERE chat_state_cache.expires_at <= now() RETURNING cache_key
  `, "objects");
  return result.length > 0;
}

// Reserve one attempt atomically before redemption, even when no tenant is connected yet.
export async function claimTeamsBindingAttempt(tenantId: string, userId: string) {
  const key = createHash("sha256").update(JSON.stringify([tenantId, userId])).digest("hex");
  const result = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES ('openwaka:teams-bind', ${key}, '1', now() + interval '15 minutes')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET
      value = CASE WHEN chat_state_cache.expires_at <= now() THEN '1' ELSE (chat_state_cache.value::int + 1)::text END,
      expires_at = CASE WHEN chat_state_cache.expires_at <= now() THEN excluded.expires_at ELSE chat_state_cache.expires_at END
    WHERE chat_state_cache.expires_at <= now() OR chat_state_cache.value::int < 5 RETURNING cache_key
  `, "objects");
  return result.length ? () => db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:teams-bind' AND cache_key = ${key}`) : null;
}
