import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, Fixture } from "./fixture";
import { scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "Slack history and final replies degrade without blind retries or cross-workspace cooldowns.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const channel = f.rooms.room;
      for (const [error, reason] of [["ratelimited", "rate_limited"], ["missing_scope", "missing_scope"], ["fixture_private_error", "read_failed"]]) {
        f.faults.set("conversations.history", [{ error, status: error === "ratelimited" ? 429 : 200 }]);
        const before = f.count("conversations.history");
        const { call } = await scriptedTurn(f, ["History unavailable."]);
        f.check(f.count("conversations.history") === before + 1 && call.input.includes("channel-context-unavailable") &&
          call.input.includes(reason) && !call.input.includes("fixture_private_error"), "safe unavailable reason " + reason);
      }
      const empty = await scriptedTurn(f, ["No earlier messages."], { channel: f.rooms.private });
      f.check(!empty.call.input.includes("channel-context-unavailable"), "empty is distinct from unavailable");
      const { hydrateSlackThreadCache, readSlackThreadCache } = await import("../../agent/lib/slack-thread-cache");
      const { slackConnectionForTeam } = await import("../../lib/slack-connection");
      const { requestSlack } = await import("../../agent/lib/slack-webhook");
      const read = async (team: Fixture, ts: string) => {
        const connection = await slackConnectionForTeam(team.team);
        if (!connection) throw new Error("Missing seeded installation");
        return requestSlack(connection, "conversations.replies", { channel: team.rooms.room, ts, limit: 20 });
      };
      const root = f.ts(20000);
      await hydrateSlackThreadCache(f.installation, channel, root, [{ user: f.users.alice, text: "cached detail", ts: f.ts(15000), thread_ts: root }], false);
      const cached = await readSlackThreadCache(f.installation, channel, root);
      f.check(!!cached && !cached.rootSeen && !cached.hydrated, "incomplete thread before upstream read");
      const before = f.count("conversations.replies");
      f.faults.set("conversations.replies", [{ error: "ratelimited", status: 429, retryAfter: 60 }]);
      const first = await read(f, root), second = await read(f, root), cold = await read(f, f.ts());
      f.check(f.count("conversations.replies") === before + 1 && [first, second].every(r => JSON.stringify(r.messages).includes("cached detail")) &&
        cold.error === "ratelimited", "upstream 429, cached fallback and workspace cooldown");
      const other = new Fixture(t, f.setup);
      await other.seed();
      f.check((await read(other, other.ts())).ok && other.count("conversations.replies") === 1, "separate installation unaffected");
      await f.sql('UPDATE "user" SET locale=\'de\' WHERE id=$1', f.alice.user);
      for (const mode of ["retry", "exhaust", "api", "quiet", "restricted"]) {
        const dest = mode === "restricted" ? f.rooms.guest : channel, thread = f.ts(4000);
        if (mode === "quiet") await f.echo(dest, thread, "Started.");
        const failure = { error: "ratelimited", status: 429, retryAfter: 1 };
        f.faults.set("chat.postMessage", mode === "retry" ? [{ error: "server_error", status: 503 }] :
          mode === "api" ? [{ error: "missing_scope" }] : [failure, failure]);
        const wire = f.calls.length;
        const result = await scriptedTurn(f, ["Release ready."], { channel: dest, ...(mode === "quiet" && { thread, follow: true }) }, "Setall, confirm the release.");
        const attempts = f.calls.slice(wire).filter(c => c.op === "chat.postMessage");
        const shared = attempts.filter(c => c.fields.channel === dest);
        const retries = shared.filter(c => JSON.stringify(c.fields).includes("Release ready."));
        t.log(JSON.stringify({ mode, statuses: attempts.map(c => c.status) }));
        if (mode === "retry") f.check(retries.length === 2 && shared.length === 2 && retries[0].status === 503 && retries[1].ok &&
          result.posts.length === 1, "503 retries only failed final post");
        if (mode === "exhaust") f.check(retries.length === 2 && retries.every(c => c.status === 429) && shared.length === 3 &&
          result.posts.length === 1 && /Entschuldigung/.test(result.reply), "two 429s then one localized recovery notice");
        if (mode === "api") f.check(shared.length === 1 && shared[0].status === 200 && !shared[0].ok && !result.posts.length, "ok:false is not a transient HTTP error");
        if (mode === "quiet" || mode === "restricted") f.check(attempts.length > 0 && shared.every(c => !c.ok && retries.includes(c)) &&
          !result.posts.some(m => m.channel === dest && !f.ephemeral.includes(m)), "no public failure notice " + mode);
        f.faults.clear();
      }
    });
  },
});
