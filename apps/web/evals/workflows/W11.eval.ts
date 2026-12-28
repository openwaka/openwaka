import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { id, contains } from "../user-cases/fixture";
import { bounded, until } from "../slack/observe";
import { browser } from "./browser";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "One early Stop targets the submitted message, and a lost stream recovers one persisted reply.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const web = await f.web(await f.member()), peer = await f.web(await f.member());
      const admission = f.gate(), retryDelete = f.gate(), generating = f.gate(), delayed = f.gate();
      const deletes: { id: string | null; status: number }[] = [];
      const cancel = (caller: typeof web, message: string) => caller.request("?messageId=" + message, { method: "DELETE" });
      const one = "Early result", two = "Recovered result";
      let submitted = "", recovering = "", watched = false, drained: Promise<unknown> | undefined;
      f.script = async (_, index) => {
        await (index ? delayed : generating).hold(f.signal);
        return index ? two : one;
      };
      await collect(f, async (sink, flush) => {
        await browser(web, { host: sink.origin, async intercept(req, url, next) {
          if (url.pathname !== "/eve/v1/web") return next();
          if (req.method() === "DELETE") {
            if (deletes.length && submitted && url.searchParams.get("messageId") === submitted) {
              await retryDelete.hold(f.signal);
            }
            const result = await next();
            deletes.push({ id: url.searchParams.get("messageId"), status: result.status });
            return result;
          }
          if (req.method() === "POST") {
            const key = req.postDataJSON().messages.at(-1).id;
            if (!submitted) {
              submitted = key;
              await admission.hold(f.signal);
            } else {
              recovering = key;
              drained = next().then(r => r.text());
              await bounded(delayed.entered, "recovery accepted", f.signal);
              return new Response("Interrupted", { status: 504 });
            }
          }
          const result = await next();
          if (recovering && url.searchParams.get("watch") === recovering)
            watched ||= (await result.clone().json()).pending.includes(recovering);
          return result;
        } }, async ({ page, send, stop, drain, switchTeam }) => {
          try {
            await send(f.key + " first");
            await bounded(admission.entered, "browser submission", f.signal);
            await stop();
            await until("pre-admission DELETE", () => deletes.length, f.signal);
            f.check(deletes[0].status === 409 && deletes[0].id === submitted, "pre-receipt conflict for same message");
            admission.release();
            await bounded(generating.entered, "parked generation", f.signal);
            f.check((await web.history(submitted)).pending.includes(submitted), "same receipt admitted");
            const accepted = page.waitForResponse(r => r.request().method() === "DELETE" && r.status() === 202, { timeout: 2600 }).catch(() => null);
            retryDelete.release();
            await Promise.race([new Promise(resolve => setTimeout(resolve, 2500)), accepted]);
            f.check(deletes.filter(d => d.status === 202 && d.id === submitted).length, "one accepted early Stop", 1);
          } finally { admission.release(); retryDelete.release(); generating.release(); }
          await until("early settlement", async () => !(await web.history(submitted)).pending.length, f.signal);
          await flush();
          const finished = () => sink.events.filter(e => e.event === "waka_turn_finished" && e.properties.org_id === web.actor.orgId);
          f.check(finished().some(e => e.properties.cancel_reason === "stop_control") &&
            !contains((await web.history()).messages, one), "early click cancels without later reply");
          f.check((await cancel(web, submitted)).status, "settled control refused", 409);
          try {
            await send(f.key + " second");
            await until("interrupted receipt watched", () => watched, f.signal);
            f.check((await cancel(peer, recovering)).status, "foreign control refused", 409);
            f.check(!contains((await web.history()).messages, two), "reply still parked at interruption");
          } finally { delayed.release(); }
          await drained;
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await page.getByText(two, { exact: true }).waitFor();
          // A read of the history that spans the end of the reply shows it as still pending, and the page skips a focus
          // during a read. Ask again instead of waiting for its next poll.
          await until("decoded recovery", async () => {
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await drain();
            return sink.events.some(e => e.event === "waka_reply_stream_recovered");
          }, f.signal, 6000);
          f.check(sink.events.filter(e => e.event === "waka_reply_stream_recovered" && e.properties.recovery_method === "history" &&
            e.properties.org_id === web.actor.orgId).length, "one recovered event", 1);
          await page.reload();
          await switchTeam(web);
          await page.getByText(two, { exact: true }).waitFor();
          f.check(await page.getByText(two, { exact: true }).count(), "one reply after reload", 1);
        });
        const active = f.gate(), message = id();
        f.script = async () => { await active.hold(f.signal); return "Stopped"; };
        const send = peer.send(f.key + " active", {}, [], message);
        try {
          await bounded(active.entered, "active control", f.signal);
          f.check((await cancel(peer, message)).status, "active control accepted", 202);
        } finally { active.release(); await send; }
        await until("active settlement", async () => !(await peer.history(message)).pending.length, f.signal);
        await flush();
        f.check(sink.events.some(e => e.event === "waka_turn_finished" && e.properties.org_id === peer.actor.orgId &&
          e.properties.cancel_reason === "stop_control"), "active Stop settles cancellation");
      });
    });
  },
});
