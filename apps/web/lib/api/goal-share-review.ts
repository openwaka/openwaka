import { beginGoalShare, conversationFilePrefix, lockLegacyShare, sha256Hex, transaction, type Database } from "@waka/db";
import { parseClickMessage, WEB_CHAT_INTRO } from "@waka/protocol/web-chat";
import type { SerializedMessage } from "chat";
import { sql } from "drizzle-orm";
import { reminderQuestionId } from "../reminder-question";
import { workspaceBlobStore } from "./blob-runtime";
import { chatFileKey, legacyFileAccess } from "./chat-file";
import { headChatUpload, parseChatUploadUrl } from "./chat-upload";

type Creator = Parameters<typeof lockLegacyShare>[1];
const digest = (value: unknown) => sha256Hex(Buffer.from(JSON.stringify(value)));

async function snapshot(tx: Database, actor: Creator, id: string) {
  const goal = await lockLegacyShare(tx, actor, id);
  if (goal.error) return { error: goal.error };
  const { thread, team, readers } = goal;
  const rows = await tx.execute<{ seq: string; value: string }>(sql`
    SELECT seq::text, value FROM chat_state_lists WHERE key_prefix='web' AND list_key=${"msg-history:" + thread}
      AND (expires_at IS NULL OR expires_at > now()) ORDER BY chat_state_lists.seq`, "objects");
  const cache = await tx.execute<{ key: string; value: string }>(sql`
    SELECT left(cache_key, ${-thread.length - 1}) AS key, value FROM chat_state_cache WHERE key_prefix='web'
      AND right(cache_key, ${thread.length + 1})=${":" + thread}
      AND ((cache_key LIKE 'uploads:%' AND (expires_at IS NULL OR expires_at > now())) OR cache_key LIKE 'answered:%')
    ORDER BY cache_key`, "objects");
  const revision = digest([actor.memberId, id, thread, team, readers, rows.map(row => row.seq), cache]);
  return { goal, rows, cache, revision };
}

type Snapshot = Extract<Awaited<ReturnType<typeof snapshot>>, { revision: string }>;

/** Include durable conversation copies, even after the chat rolls over. Personal links need a reader who can open them. */
async function review({ organizationId: orgId, userId, memberId }: Creator, { goal, rows, cache, revision }: Snapshot) {
  const root = conversationFilePrefix(orgId, goal.chatId);
  const objects = workspaceBlobStore().objects();
  const files = new Map<string, string>();
  for await (const { key } of objects.list(root)) {
    const match = /^([a-f0-9]{64})\/([^/]+)$/.exec(key.slice(root.length));
    if (match) files.set(match[1] + "/" + match[2], match[2]!);
  }
  const state = new Map(cache.map(item => [item.key, item.value]));
  for (const [key, value] of state) {
    if (!key.startsWith("uploads:")) continue;
    for (const { url } of JSON.parse(value) as { url: string }[]) {
      const upload = parseChatUploadUrl(url);
      if (upload?.orgId === orgId && !files.has(url) && await headChatUpload(orgId, userId, upload.hash, upload.filename)) {
        files.set(url, upload.filename);
      }
    }
  }
  // The last invitation permits the widest range of earlier replies. Read-only team members have a separate rule.
  const latest = goal.readers.map(person => person.since).sort((a, b) => +b - +a)[0];
  const invited = latest && legacyFileAccess(rows, memberId, latest);
  const team = goal.team && legacyFileAccess(rows, memberId, null);
  let messages = 0;
  const questions = new Set<string>();
  for (const { value } of rows) {
    const message = JSON.parse(value) as SerializedMessage;
    const { id, author, text, replyTo } = message;
    if (author.isMe) {
      if (id.startsWith("run-") && state.get("answered:" + id) === '"expired"') continue;
      if (!text) continue;
      for (const [, path, hash, encoded] of value.matchAll(/(\/api\/orgs\/[^/"]+\/files\/([a-f0-9]{64})\/([^"\s/?#]+))"/g)) {
        if (!path!.startsWith("/api/orgs/" + encodeURIComponent(orgId) + "/") || !(invited?.(path!) || (team && team(path!)))) continue;
        let name: string;
        try { name = decodeURIComponent(encoded!); } catch { continue; }
        const key = hash + "/" + name;
        if (!/[/\\\p{Cc}]/u.test(name) && !files.has(key) && await objects.head(chatFileKey(orgId, userId, hash!, name))) files.set(key, name);
      }
    } else if (parseClickMessage(text) || ((!text || text.trim() === WEB_CHAT_INTRO) && !state.has("uploads:" + id))) continue;
    if (replyTo?.author.isMe && replyTo.id === reminderQuestionId(id)) questions.add(replyTo.id);
    messages++;
  }
  const names = [...files.values()].sort();
  return { revision: digest([revision, [...files.keys()].sort()]), messages: messages + questions.size,
    fileCount: names.length, filenames: names.slice(0, 4) };
}

/** Never hold the goal lock during object storage requests. Recheck the exact retained rows and grants before committing. */
export async function reviewGoalShare(actor: Creator, id: string, confirmed?: string) {
  const current = await transaction(tx => snapshot(tx, actor, id));
  if (current.error) return { ok: false, error: current.error } as const;
  const preview = await review(actor, current);
  if (!confirmed) return { ok: true, preview } as const;
  if (preview.revision !== confirmed) return { ok: false, error: "conflict" } as const;
  return transaction(async tx => {
    const fresh = await snapshot(tx, actor, id);
    if (fresh.error || fresh.revision !== current.revision) return { ok: false, error: fresh.error ?? "conflict" } as const;
    const { row, thread, team, readers } = fresh.goal;
    await beginGoalShare(tx, row, thread, team ? null : readers.map(person => person.name));
    return { ok: true, shared: true } as const;
  });
}
