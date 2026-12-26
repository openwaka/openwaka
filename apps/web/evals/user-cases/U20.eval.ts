import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, protocol } from "./fixture";
import { blobs, fill, upload } from "./storage";
import { CHAT_UPLOAD_PART_BYTES as limit } from "@waka/protocol/chat-upload-limits";

export default defineEval<typeof config>({
  description: "Invalid Web input, upload ordering, expiry, storage quotas and lock contention.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 60_000,
  async test(t) {
    await protocol(t, async f => {
      const { memberUploadPartsPrefix, receiveChatUploadPart } = await import("../../lib/api/chat-upload");
      const actor = await f.member(), web = await f.web(actor);
      const part = Buffer.alloc(limit), small = Buffer.from("1,2");
      f.check((await web.send(f.key, {}, [], id(), "")).status, "unsigned web", 401);
      for (const [index, text] of ["", "   "].entries()) {
        const r = await web.send(text);
        f.check([400, 422].includes(r.status) || r.status === 200 && !r.text.includes("text-delta"), "bounded blank stream " + index);
        const h = await web.history(r.messageId);
        f.check(!h.pending.length && !h.handled.length && !(await f.sql("SELECT 1 FROM chat_state_cache WHERE key_prefix='web' AND cache_key LIKE $1",
          "receipt:%:" + r.messageId)).length, "no blank delivery " + index);
      }
      f.check(f.models.length, "no inference", 0);
      f.check((await upload(web, small, 0, 1, "")).status, "unsigned upload", 401);
      f.check((await upload(web, small, 0, 1, web.cookie, limit + 1)).status, "declared size refused", 413);
      f.check((await upload(web, Buffer.alloc(limit + 1))).status, "stream size refused", 413);
      f.check((await upload(web, small, -1)).status, "invalid index", 400);
      f.check((await upload(web, small, 1, 2)).status, "missing predecessor", 400);
      const objects = (await blobs(f)).objects();
      const prefix = memberUploadPartsPrefix(actor.orgId, actor.userId);
      const keys = Array.from({ length: 10 }, () => prefix + id() + "/0");
      for (const key of keys) await objects.put(key, small);
      f.check((await upload(web, part, 0, 2)).status, "eleventh open upload refused", 429);
      const uploadId = id();
      await receiveChatUploadPart({ ...actor, bytes: part, name: "fresh.csv", uploadId, part: 0, parts: 2, nowMs: Date.now() + 3600000 });
      f.check((await Promise.all(keys.map(key => objects.get(key)))).every(x => !x) && !!await objects.get(prefix + uploadId + "/0"),
        "expired prefixes swept and slot reused");
      const full = await f.member(), inventory = await fill(f, full);
      f.check((await upload(await f.web(full), small)).status, "full organization refused", 507);
      f.check((await inventory()).length, "no quota overrun", 1);
      const busy = await f.web(await f.member());
      const lock = await f.setup.pool.connect();
      try {
        await lock.query("BEGIN");
        await lock.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["waka:chat-upload-parts:" + busy.actor.orgId]);
        const r = await upload(busy, small);
        f.check(r.status === 503 && r.headers.get("retry-after") === "1" && (await r.json()).retryable, "busy lock gives retry hint");
        const pending = [];
        for await (const item of objects.list(busy.actor.orgId + "/")) pending.push(item);
        f.check(pending.length, "no write under lock", 0);
      } finally { await lock.query("ROLLBACK"); lock.release(); }
      f.check((await upload(busy, small)).status, "valid part after release", 200);
    });
  },
});
