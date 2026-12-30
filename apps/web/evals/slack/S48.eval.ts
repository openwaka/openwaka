import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { dispatch, envelope, signed } from "./events";
import { bounded, until } from "./observe";
import type { Fields } from "./assertions";

export default defineEval<typeof config>({
  description: "Webhook retries and paired deliveries do not duplicate a turn, join, wave or Stop.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const channel = f.rooms.room;
      async function copies(event: Fields) {
        const bytes = signed(event);
        for (const retry of [false, true, true]) {
          const ack = await dispatch(t, f.setup.slack.tasks, bytes, retry);
          f.check(ack.status, "signed acknowledgment", 200);
        }
        return bytes;
      }
      for (const paired of [false, true]) {
        const ts = f.ts(), before = f.models.length, posts = f.accepted.length;
        const message = { type: "app_mention", channel, channel_type: "channel", ts, user: f.users.alice, text: "<@" + f.users.bot + "> Confirm the release." };
        f.messages.push(message);
        const event = envelope(f, message);
        // Eve keeps a private per-receiver seen set. Capture just this nonce so a
        // fourth request can exercise the real session store with a cold seen set.
        let marker: { evict(): boolean; present(): boolean } | undefined;
        let request: ReturnType<typeof signed> | undefined;
        if (!paired) {
          const add = Set.prototype.add;
          try {
            Set.prototype.add = function (value) {
              if (value === `${event.api_app_id}:${event.event_id}` && new Error().stack?.includes("markEventHandled")) {
                marker = { evict: () => this.delete(value), present: () => this.has(value) };
              }
              return add.call(this, value);
            };
            request = await copies(event);
          } finally { Set.prototype.add = add; }
        } else {
          await f.send(event);
          await f.send(envelope(f, { ...message, type: "message" }));
        }
        const first = await until("first admission", () => f.models[before], f.signal);
        await f.settled(first);
        const turn = await bounded(t.target.attach(first.active.sessionId).nextTurn(), "delivery", f.signal);
        const cache = JSON.parse((await f.cache("thread", channel, ts))!);
        f.check(f.models.length === before + 1 && f.accepted.length === posts + 1 && turn.events.filter(e => e.type === "delivery.admitted").length === 1,
          paired ? "paired mention and subscription admit once" : "retry admits once in warm receiver");
        f.check(f.calls.filter(c => c.op.startsWith("reactions.") && c.fields.name === "eyes" && c.fields.timestamp === ts).map(c => c.op),
          "mention marked as seen, then cleared", ["reactions.add", "reactions.remove"]);
        f.check(cache.messages.length === 2 && cache.messages.filter((m: Fields) => m.ts === ts).length === 1, "one human and one bot entry");
        if (!paired) {
          if (!request || !marker?.evict()) throw new Error("Missing Eve receiver seen-event marker");
          const ack = await dispatch(t, f.setup.slack.tasks, request, true);
          const after = JSON.parse((await f.cache("thread", channel, ts))!);
          t.log(JSON.stringify({ scope: "cold receiver seen set, same durable session", requests: f.models.length - before }));
          f.check(ack.status === 200 && marker.present() && f.models.length === before + 1 &&
            f.accepted.length === posts + 1 && after.messages.length === 2 && !(await f.active()).length,
            "cold receiver admits no duplicate effect");
        }
      }
      const posts = f.accepted.length;
      await copies(envelope(f, { type: "member_joined_channel", channel, channel_type: "C", user: f.users.bot }));
      await copies(envelope(f, { type: "message", subtype: "channel_join", ts: f.ts(), channel, user: f.users.alice }));
      f.check(f.accepted.length === posts + 1 && f.calls.filter(c => c.op === "reactions.add" && c.fields.name === "wave").length === 1,
        "one greeting and one wave");
      const root = f.ts(), gate = f.hold(), index = f.models.length;
      const pending = f.message("Prepare release report", { ts: root });
      try {
        await bounded(gate.entered, "live stop target", f.signal);
        await copies(envelope(f, { type: "agent_session_stopped", channel, thread_ts: root, user: f.users.alice }));
        f.check((await f.settled(f.models[index])).outcome === "cancelled" &&
          f.accepted.filter(p => p.thread_ts === root && /Stopped by/.test(p.text)).length === 1, "one cancellation and stop note");
      } finally { gate.release(); await pending; }
    });
  },
});
