import { db, webThreadId } from "@waka/db";
import type { JobMatch } from "@waka/protocol/api";
import { plainText } from "@waka/protocol/morning-updates";
import { isVerbatim } from "@waka/protocol/web-chat";
import { sql } from "drizzle-orm";

import type { JobRecord } from "./jobs";

const FOUND = 30;
const CHARS_BEFORE = 40, CHARS_FROM = 120;
/** What a card holds besides its words. */
const MARKUP = "<!--[^>]*-->|<br>";

const contains = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** Plain text around the first place where `query` stands. */
function excerptOf(text: string, query: string) {
  const words = text.replace(new RegExp(MARKUP, "g"), " ");
  const plain = (isVerbatim(text) ? plainText(words) : words).replace(/\s+/g, " ").trim();
  const found = Math.max(0, plain.toLowerCase().indexOf(query.toLowerCase()));
  const before = Array.from(plain.slice(0, found)), rest = Array.from(plain.slice(found));
  return (before.length > CHARS_BEFORE ? "…" : "") + before.slice(-CHARS_BEFORE).join("") + rest.slice(0, CHARS_FROM).join("") + (rest.length > CHARS_FROM ? "…" : "");
}

/**
 * The member's main chat and those of these conversations of theirs whose title or messages contain `query`, by the latest
 * message that does. It finds only what the page of a conversation shows. The limit ends the search early, so the most recent
 * conversations are read first. Reading a message as JSON is slow, so only one whose stored form has the text is.
 */
export async function searchMessages(memberId: string, conversations: { id: string; title: string; record: JobRecord }[], query: string): Promise<JobMatch[]> {
  const places = [
    { id: "chat", title: "Setall", at: "", titled: false },
    ...conversations.map(({ id, title, record }) => ({ id, title, at: record.at, titled: title.toLowerCase().includes(query.toLowerCase()) }))
      .sort((a, b) => b.at.localeCompare(a.at)),
  ];
  const hidden = conversations.flatMap(({ record }) => record.quiet ?? []);
  const message = sql`kept.value::jsonb`, text = sql`${message} ->> 'text'`;
  const rows = await db.execute<{ id: string; text: string | null; at: string | null }>(sql`
    SELECT place.id, hit.text, hit.at
    FROM unnest(${sql.param(places.map(({ id }) => id))}::text[], ${sql.param(places.map(({ id }) => webThreadId(memberId, id)))}::text[],
      ${sql.param(places.map(({ titled }) => titled))}::boolean[]) WITH ORDINALITY AS place(id, thread, titled, rank)
    LEFT JOIN LATERAL (
      SELECT ${text} AS text, ${message} #>> '{metadata,dateSent}' AS at FROM chat_state_lists kept
      WHERE key_prefix = 'web' AND list_key = 'msg-history:' || place.thread AND (expires_at IS NULL OR expires_at > now())
        AND CASE WHEN kept.value ILIKE ${contains(JSON.stringify(query).slice(1, -1))} THEN
          CASE WHEN ${text} LIKE '%<%' THEN regexp_replace(${text}, ${MARKUP}, ' ', 'g') ELSE ${text} END ILIKE ${contains(query)}
          -- The page's own first message, and a click on a card.
          AND ${text} NOT LIKE '[waka:%' AND ${message} ->> 'id' <> ALL (${sql.param(hidden)}::text[])
          -- A card that nobody answered in time.
          AND COALESCE((SELECT answer.value FROM chat_state_cache answer WHERE answer.key_prefix = 'web'
            AND answer.cache_key = 'answered:' || (${message} ->> 'id') || ':' || place.thread), '') <> '"expired"'
        ELSE false END
      ORDER BY seq DESC LIMIT 1
    ) hit ON true
    WHERE place.titled OR hit.text IS NOT NULL
    ORDER BY place.rank LIMIT ${FOUND}
  `, "objects");
  return rows.map(({ id, text, at }) => {
    const place = places.find((candidate) => candidate.id === id)!;
    return { id, title: place.title, excerpt: text === null ? null : excerptOf(text, query), at: at ?? place.at };
  }).sort((a, b) => b.at.localeCompare(a.at));
}
