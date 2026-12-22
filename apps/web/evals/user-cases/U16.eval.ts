import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, inSession, protocol, webSession, type Web } from "./fixture";
import { bounded, until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Stop targets a current owned receipt and expires at settlement.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { channel } = await import("../../agent/channels/web");
      const route = channel.routes.find(r => r.method === "DELETE");
      if (!route) throw new Error("No Web Stop route");
      const owner = await f.web(await f.member()), peer = await f.web(await f.member());
      const first = id(), other = id(), normal = id(), newer = id();
      const a = f.gate(), b = f.gate(), c = f.gate();
      f.script = async prompt => {
        if (prompt.includes(newer)) await c.hold(f.signal);
        else if (prompt.includes(first)) await a.hold(f.signal);
        else if (prompt.includes(other)) await b.hold(f.signal);
        return "Delivered";
      };
      const controls: string[][] = [];
      // Observe the exact control selected by the production handler, forwarding it
      // through the local Web endpoint to exercise Eve's live cancellation as well.
      async function stop(web: Web, msg?: string, cookie = web.cookie) {
        const query = msg ? "?messageId=" + msg : "";
        const req = new Request(f.setup.slack.origin + "/eve/v1/web" + query, { method: "DELETE", headers: { cookie } });
        const res = await route!.handler(req, { attachSession: (session: string) => ({
          cancel: async ({ turnId }: { turnId: string }) => {
            controls.push([session, turnId]);
            const actual = await web.request(query, { method: "DELETE" }, cookie);
            if (actual.status !== 202) throw new Error("Local cancellation returned " + actual.status);
          },
        }) } as never);
        return res.status;
      }
      const start = (web: Web, value: string) => web.send(f.key + " " + value, {}, [], value);
      const one = start(owner, first), two = start(peer, other);
      try {
        await bounded(Promise.all([a.entered, b.entered]), "two held threads", f.signal);
        f.check([await stop(owner, first, ""), await stop(owner), await stop(owner, other), await stop(owner, id())],
          "unsigned, missing, foreign and unknown", [401, 400, 409, 409]);
        f.check(controls.length, "no unauthorized controls", 0);
        const target = await owner.active();
        f.check(await stop(owner, first), "active Stop accepted", 202);
        a.release();
        await one;
        await until("stopped receipt settled", async () => !(await owner.history(first)).pending.length, f.signal);
        f.check(controls, "one matching control", [[target.sessionId, target.turnId]]);
        f.check(await stop(owner, first), "cancelled receipt is stale", 409);
        f.check((await peer.history(other)).pending, "peer still active", [other]);
        b.release();
        await two;
        await until("normal settlement", async () => (await peer.history(other)).handled.includes(other), f.signal);
        f.check(await stop(peer, other), "completed receipt is stale", 409);
        f.check(controls.length, "no repeat controls after settlement", 1);
        const next = start(owner, newer);
        try {
          await bounded(c.entered, "new target", f.signal);
          const active = await owner.active();
          const adapter = Reflect.get(channel, "adapter");
          const session = await webSession(owner.actor, target.sessionId);
          await inSession(session, view => adapter["delivery.settled"]({ type: "delivery.settled", data: { deliveryId: target.receipts[0].slice(target.sessionId.length + 1), outcome: "cancelled" } },
            { session, view, state: {} }));
          f.check(await owner.active(), "late settlement preserves newer target", active);
          f.check(await stop(owner, newer), "newer receipt usable", 202);
        } finally { c.release(); await next; }
      } finally { a.release(); b.release(); await Promise.all([one, two]); }
      f.check((await start(await f.web(await f.member()), normal)).status, "fresh normal delivery", 200);
    });
  },
});
