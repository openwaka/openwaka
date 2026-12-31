import { db, webThreadId } from "@waka/db";
import type { JobMatch } from "@waka/protocol/api";
import { plainText } from "@waka/protocol/morning-updates";
import { isVerbatim } from "@waka/protocol/web-chat";
import { sql } from "drizzle-orm";

import type { JobRecord } from "./jobs";

const FOUND = 30;
const CHARS_BEFORE = 24, CHARS_FROM = 120;
/** What a card holds besides its words. */
const MARKUP = "<!--[^>]*-->|<br>";

const contains = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

/** Plain text around the first place where `query` stands, from the start of a word to the end of one. */
export function excerptOf(text: string, query: string) {
  const shown = text.replace(new RegExp(MARKUP, "g"), " ");
  const plain = (isVerbatim(text) ? plainText(shown) : shown).replace(/\s+/g, " ").trim();
  const found = Math.max(0, plain.toLowerCase().indexOf(query.toLowerCase()));
  const words = WORDS.segment(plain), last = found + query.length;
  let from = Math.max(0, found - CHARS_BEFORE), to = Math.min(plain.length, found + CHARS_FROM);
  if (from) {
    const cut = words.containing(from)!, next = cut.index < from ? cut.index + cut.segment.length : from;
    // Without the marks that ended what stood before. A word that reaches into the match is cut where it was.
    if (next <= found) from = next + plain.slice(next, found).match(/^[\s.,;:!?…)\]}»”’、。，；：！？）】」』-]*/)![0].length;
  }
  if (to < plain.length) {
    const cut = words.containing(to)!;
    if (cut.index >= last) to = cut.index;
  }
  return (from ? "…" : "") + plain.slice(from, to).trimEnd() + (to < plain.length ? "…" : "");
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
