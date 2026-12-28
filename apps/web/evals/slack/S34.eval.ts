import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, schedule } from "./fixture";
import { auto, begin, card, click, control, docs, has, post, preview, publish, reject, resume, reviewKey, scriptedTurn, stopWaiting } from "./flows";
import { barrier, bounded } from "./observe";
import { visibleText } from "./assertions";

export default defineEval<typeof config>({
  description: "External review protects guide links through approval, failure, retry and expiry.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const channel = f.rooms.connect;
      const shares = (root: string) => f.messages.filter(m => m.channel === channel && m.thread_ts === root && m.user === f.users.bot);
      const first = await begin(f, "Publish a new one-page Doc titled Launch Guide with a checklist for launch day. Send the guide link here for our partners.", { channel, actor: "bob" });
      const guide = (await docs(f))[0], dm = card(f, post);
      f.check(guide?.visibility === "team" && !!dm && dm.channel === f.dm(f.users.bob) &&
        /public[\s\S]*link/i.test(visibleText(dm)) && JSON.stringify(dm).includes(f.origin + "/p/" + guide.id) &&
        !shares(first.root).length && has(dm, auto), "private guide preview, public-link warning and admin opt-in");
      if (dm && guide) {
        let published = false;
        f.before = async (op, fields) => {
          if (op === "chat.postMessage" && fields.channel === channel) published = (await docs(f))[0]?.visibility === "public";
        };
        const payload = await click(f, dm, post, "bob");
        f.before = undefined;
        await f.send(payload, true);
        f.check(published && shares(first.root).length === 1 && !has(dm, post) &&
          shares(first.root)[0].text.includes("https://docs.example.test/p/" + guide.id), "publish before delivery, rewrite and clean once");
      }
      await stopWaiting(f, first);
      const expiry = async (id: string) => (await f.sql("SELECT expires_at::text AS expiry FROM chat_state_cache WHERE key_prefix=$1 AND cache_key=$2",
        "openwaka:slack-review:" + f.org, id))[0]?.expiry;
      for (const mode of ["reject", "expired", "blocked", "retry", "partial"]) {
        const draft = await preview(f, mode, "alice", [[publish(mode)], mode === "partial" ? "a".repeat(15000) : mode]);
        const msg = draft.review, staged = (await docs(f)).find(d => d.title === mode);
        if (!msg || !staged) { f.check(false, mode + " staged"); continue; }
        const key = reviewKey(msg), initial = await expiry(key);
        f.check(/ask an admin/i.test(visibleText(msg)) && !has(msg, auto) &&
          JSON.stringify(msg).includes(f.origin + "/p/" + staged.id), "member hint and appended private link " + mode);
        if (mode === "expired") await f.sql("UPDATE chat_state_cache SET expires_at=now()-interval '1 second' WHERE cache_key=$1", key);
        if (mode === "blocked") await f.sql("UPDATE slack_connection SET allow_external_channels=false WHERE id=$1", f.installation);
        let tries = 0;
        f.before = async (op, fields) => {
          if (op === "chat.postMessage" && fields.channel === channel && ++tries === (mode === "partial" ? 2 : mode === "retry" ? 1 : 0))
            f.faults.set(op, [{ error: "channel_not_found" }]);
        };
        const from = f.calls.length;
        const action = await click(f, msg, mode === "reject" ? reject : post);
        f.before = undefined;
        const count = () => shares(draft.root).length;
        if (mode === "blocked") {
          f.check(!count() && await expiry(key) === initial, "workspace denial leaves draft private");
          await f.sql("UPDATE slack_connection SET allow_external_channels=true WHERE id=$1", f.installation);
          await f.click(msg, reject);
        } else if (mode === "retry") {
          f.check(!count() && !!initial && await expiry(key) === initial && (await docs(f)).find(d => d.id === staged.id)?.visibility === "team" &&
            // Only the person who pressed the button sees this notice.
            f.calls.slice(from).some(c => c.op === "callback" && c.ok && /retry/.test(String(c.fields.text))), "failed send restores review at original expiry");
          await f.click(msg, post);
          f.check(count() === 1 && shares(draft.root)[0].text.includes("https://docs.example.test/p/" + staged.id), "manual retry posts appended public link");
        } else if (mode === "partial") {
          await f.send(action, true);
          f.check(count() === 1 && !await expiry(key) && f.accepted.some(m => m.channel === f.rooms.dm && /part of the draft/.test(m.text)), "partial delivery warns privately and cannot replay");
        } else f.check(!count() && !(await docs(f)).some(d => d.id === staged.id) && !has(msg, post) &&
          (mode === "reject" ? /discarded/ : /expired/).test(msg.text), mode + " removes staged guide and says so");
      }
      const gate = barrier();
      f.afterStore = async m => { if (has(m, post)) await gate.hold(f.signal); };
      const racing = scriptedTurn(f, ["Early draft"], { channel });
      try {
        await bounded(gate.entered, "early preview", f.signal);
        const earlyCard = card(f, post)!;
        f.check(earlyCard.channel === f.rooms.dm && !f.messages.some(m => m.channel === channel &&
          m.user === f.users.bot && m.text.includes("Early draft")), "early preview is private");
        await f.click(earlyCard, post);
      } finally { gate.release(); f.afterStore = undefined; }
      const early = await racing;
      f.check(shares(early.root).length === 1, "N7 immediate click during delayed API acknowledgment is honored");
      const pending = card(f, post);
      if (!shares(early.root).length && pending) await f.click(pending, reject);
      await control(f, async () => {
        const from = f.models.length;
        f.script = (_, i) => i === from ? [schedule()] : "No changes.";
        f.faults.set("conversations.open", [{ error: "missing_scope" }]);
        const req = await begin(f, "Schedule a release check.", { channel });
        f.check(req.posts.some(m => m.channel === f.rooms.dm && has(m, "approve")) && !shares(req.root).length &&
          f.calls.some(c => c.op === "conversations.open" && c.error === "missing_scope"), "approval falls back to direct DM without im:write");
        if (req.posts.some(m => has(m, "deny"))) await resume(f, req, "deny");
        else await stopWaiting(f, req);
      });
      const optIn = await preview(f, "Post this", "bob");
      if (optIn.review && has(optIn.review, auto)) await f.click(optIn.review, auto, "bob");
      f.check((await f.sql("SELECT * FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", f.org, channel))
        .some(p => p.thread_reply_mode === "auto" && p.new_posts_mode === "auto"), "admin can opt in to direct posting");
    });
  },
});
