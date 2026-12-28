import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { envelope } from "./events";
import { bounded, until } from "./observe";

export default defineEval<typeof config>({
  description: "Native Stop cancels only the tracked interactive owner or eligible colleague.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const { trackSlackReply } = await import("../../agent/lib/slack-agent-session");
      for (const [channel, actor] of [[f.rooms.room, "alice"], [f.rooms.private, "bob"], [f.rooms.dm, "alice"]] as const) {
        const gate = f.hold(), root = f.ts(), index = f.models.length, before = f.accepted.length;
        const pending = f.message("Write a rollout summary.", { channel, ts: root });
        const stop = (user: string, thread = root) => envelope(f, { type: "agent_session_stopped", channel, thread_ts: thread, user });
        try {
          await bounded(gate.entered, "processing", f.signal);
          const call = f.models[index];
          const actorStop = stop(f.users[actor]);
          await f.send(stop(f.users.guest));
          await f.send(stop(f.users.alice, f.ts(1000)));
          if (channel === f.rooms.dm) await f.send(stop(f.users.bob));
          await f.send(actorStop, true);
          f.check((await f.active()).some(row => row.sessionId === call.active.sessionId && row.turnId === call.active.turnId) &&
            f.accepted.length === before, "ignored stops leave exact target running");
          await f.send(actorStop);
          const trace = await f.settled(call);
          f.check(trace.outcome, "target cancelled", "cancelled");
          await f.send(stop(f.users[actor]));
          // The cancelled turn posts the note itself after it settles.
          await until("stop note", () => f.accepted.length > before, f.signal);
          f.check(f.accepted.slice(before).map(p => [p.channel, p.thread_ts, p.text]), "one attributed stop note",
            [[channel, root, "Stopped by <@" + f.users[actor] + ">"]]);
          f.check(f.calls.some(c => c.op === "agents.sessions.setStatus" && c.fields.thread_ts === root && c.fields.status === "active"), "status restored");
          f.check((await f.active()).length, "removed stop record", 0);
          if (channel === f.rooms.room) {
            const thread = channel + ":" + root;
            const key = await trackSlackReply({ attributes: { orgId: f.org, slackTeamId: f.team, slackUserId: f.users.alice,
              slackThreadId: thread } }, thread, call.active.sessionId, call.active.turnId);
            await f.send(stop(f.users.alice));
            f.check(!!key && f.accepted.length === before + 1, "stale turn cannot post a second stop note");
            await f.sql("DELETE FROM chat_state_cache WHERE key_prefix='openwaka:slack-active' AND cache_key=$1", key);
          }
        } finally { gate.release(); await pending; }
      }
      const token = f.rooms.room + ":" + f.ts();
      await trackSlackReply({ attributes: { orgId: f.org, slackTeamId: f.team, slackUserId: f.users.alice, slackThreadId: token,
        scheduledSegmentId: "scheduled" } }, token, "untracked", "scheduled");
      f.check((await f.active()).length, "scheduled work is never a stop target", 0);
    });
  },
});
