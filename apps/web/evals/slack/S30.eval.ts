import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { docs, post, preview, publish, reject, reviewKey } from "./flows";

export default defineEval<typeof config>({
  description: "An edited staged document requires a fresh review before any sharing or cleanup.",
  tags: ["slack-protocol"],
  timeoutMs: 240_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      for (const mode of ["post", "reject", "expire", "rollback", "mixed", "unchanged"]) {
        const title = "Rollout " + mode;
        const tools = [publish(title)];
        if (mode === "mixed") tools.push(publish("Companion"));
        const { review, root, observed } = await preview(f, title, "alice", [tools, "Review the new guide."]);
        observed.calledTool("publish_doc", { status: "completed" });
        const staged = (await docs(f)).find(row => row.title === title);
        if (!review || !staged) { f.check(false, mode + " staged Doc and review controls"); continue; }
        const key = reviewKey(review);
        f.check(staged.visibility === "team" && staged.number === 1, "private v1 before " + mode);
        const edit = async (version: number) => f.doc(title, "Unreviewed revision " + (version + 1), { docId: staged.id, expectedVersion: version });
        if (!["unchanged", "rollback"].includes(mode)) await edit(1);
        if (mode === "expire") {
          await f.sql("UPDATE chat_state_cache SET expires_at=now()-interval '1 second' WHERE cache_key=$1 AND key_prefix=$2", key, "openwaka:slack-review:" + f.org);
        }
        const start = f.accepted.length;
        if (mode === "rollback") {
          f.before = async (op, fields) => {
            if (op === "chat.postMessage" && fields.channel === f.rooms.connect) {
              f.before = undefined;
              await edit(1);
              await f.sql("UPDATE doc SET visibility='public' WHERE id=$1", staged.id);
              f.faults.set(op, [{ error: "channel_not_found" }]);
            }
          };
        }
        await f.click(review, mode === "reject" ? reject : post);
        f.before = undefined;
        const after = await docs(f);
        const current = after.find(row => row.id === staged.id);
        const posts = f.accepted.slice(start);
        const shared = posts.some(p => p.channel === f.rooms.connect && p.thread_ts === root);
        if (mode === "unchanged") {
          f.check(shared && current?.visibility === "public", "unchanged control published");
          continue;
        }
        f.check(current?.number === 2 && current.sha256 !== staged.sha256, "N1 " + mode + " retains edited bytes");
        f.check(!shared && current?.visibility === (mode === "rollback" ? "public" : "team"), "N1 " + mode + " cannot publish or overwrite new state");
        if (mode === "post") f.check(posts.some(m => m.channel === f.rooms.dm && /review|changed|updated/i.test(m.text)), "private stale-review recovery");
        if (mode === "mixed") f.check(after.some(row => row.title === "Companion" && row.visibility === "team"), "atomic publication of mixed set");
      }
    });
  },
});
