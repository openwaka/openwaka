import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { createHash } from "node:crypto";
import { id } from "../user-cases/fixture";
import { blobs, route } from "../user-cases/storage";
import { atLimit, keys } from "./limits";

export default defineEval<typeof config>({
  description: "A ready upload resolves to its saved copy and fits the remaining workspace paths.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { parseChatUploadUrl } = await import("../../lib/api/chat-upload");
      const web = await f.web(await f.member()), { orgId, userId } = web.actor;
      const store = (await blobs(f)).objects(), prefix = orgId + "/member/" + userId + "/";
      const post = (name: string, body: string) => route("orgs/[orgId]/uploads", { orgId }, web.cookie, {
        method: "POST", body, query: "?" + new URLSearchParams({ upload: id(), name, part: "0", parts: "1" }),
      });
      const get = async (url: string) => {
        const ref = parseChatUploadUrl(url);
        if (!ref) throw new Error("Non-canonical upload reference");
        return route("orgs/[orgId]/uploads/[hash]/[filename]", ref, web.cookie);
      };
      const family = "👨‍👩‍👧‍👦";
      for (const [name, expected] of [
        ["表".repeat(108) + family + "明".repeat(42) + ".xlsx", "表".repeat(108) + ".xlsx"],
        ["U\u0308bersicht.pdf", "Übersicht.pdf"], ["folder\\x/y\u0001z.csv", "y_z.csv"],
      ]) {
        const body = id(), hash = createHash("sha256").update(body).digest("hex").slice(0, 24);
        const file = await (await post(name, body)).json();
        const ref = parseChatUploadUrl(file.url)!;
        f.check(file.filename === expected && ref.filename === expected && ref.orgId === orgId && ref.hash === hash,
          "canonical name " + expected.slice(-4));
        const key = prefix + "workspace/inbox/" + hash + "/" + expected;
        f.check(Buffer.byteLength(key) < 1024 && !!await store.head(key) && await (await get(file.url)).text() === body,
          "key and bytes " + expected.slice(-4));
      }
      const name = "orders.csv", original = "quantity\n42", edit = "quantity\n73";
      const first = await (await post(name, original)).json(), before = await keys(f, prefix);
      const same = await (await post(name, original)).json();
      f.check(same.url === first.url && JSON.stringify(before) === JSON.stringify(await keys(f, prefix)), "identical bytes deduplicated");
      const key = before.find(path => path.endsWith("/" + name))!;
      await store.put(key, Buffer.from(edit));
      f.check(await (await get(first.url)).text() === edit, "link opens the edited copy");
      const retry = await post(name, original), result = await retry.json();
      f.check(retry.ok ? await (await get(result.url)).text() === original : retry.status === 409 && !!result.error,
        "reattachment yields readable reference or explicit conflict");
      f.check(Buffer.from((await store.get(key))!.bytes).toString() === edit, "edit preserved");
      const renamed = await (await post("fresh.csv", original)).json();
      f.check(await (await get(renamed.url)).text() === original, "renamed retry works");
      const prior = await keys(f, prefix);
      const send = () => post("new.csv", "new digest");
      const tight = await atLimit(prior.length + 1, send);
      f.t.log(JSON.stringify({ capacity: tight.status, uncaught: tight.body.uncaught }));
      f.check(tight.status === 507 && tight.body.error === "quota_exceeded", "one free path reports 507");
      f.check(JSON.stringify(await keys(f, prefix)) === JSON.stringify(prior), "insufficient paths leave no directory");
      const ample = await atLimit(prior.length + 2, send);
      f.check(ample.status === 200 && await (await get(ample.body.url)).text() === "new digest", "two free paths suffice");
    });
  },
});
