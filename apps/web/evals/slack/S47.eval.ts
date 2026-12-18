import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { setTimeout as delay } from "node:timers/promises";
import { id } from "./slack-api";
import { scriptedTurn } from "./flows";
import { bounded, until } from "./observe";

export default defineEval<typeof config>({
  description: "Paginated audience verification fails closed and stops within a bounded request budget.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const { verifiedSlackAudience } = await import("../../agent/lib/slack-channel-meta");
      const { sandboxSpace } = await import("../../agent/lib/workspace");
      const channel = f.rooms.room;
      const people = [f.users.alice, f.users.bob, f.users.bot];
      while (people.length < 450) {
        const member = id("U");
        people.push(member);
        f.profiles.set(member, { ...f.profiles.get(f.users.bob), id: member });
      }
      f.rosters.set(channel, people);
      const verify = () => verifiedSlackAudience("public", f.token, f.team, channel, [f.users.alice, f.users.bot], f.signal);
      const measure = async (label: string) => {
        const start = Date.now(), before = f.calls.length;
        const audience = await bounded(verify(), label, f.signal, 10000);
        const pages = f.calls.slice(before);
        t.log(JSON.stringify({ label, audience, elapsed: Date.now() - start, pages: pages.length, pending: pages.filter(p => !p.status).length }));
        f.check(pages.every(p => p.status !== undefined), label + " no outstanding requests");
        return { pages, audience };
      };
      const fast = await measure("fast");
      f.check(fast.audience === "public" && fast.pages.filter(p => p.op === "conversations.members").length === 3 &&
        fast.pages.filter(p => p.op === "users.list").length === 3, "450 listeners across three pages each");
      for (const mode of ["slow", "failure", "restricted"]) {
        const start = Date.now(), before = f.calls.length;
        let stalled = false;
        f.profiles.get(people.at(-1)!)!.is_restricted = mode === "restricted";
        f.before = async (op, fields) => {
          if (op !== "users.list" || fields.cursor !== "400") return;
          if (mode !== "restricted" && !stalled) {
            stalled = true;
            await delay(1800, undefined, { signal: f.signal });
          }
          if (mode === "failure") f.faults.set(op, [{ error: "missing_scope" }]);
        };
        const result = await scriptedTurn(f, ["Check complete."]);
        const auth = await f.roomAuth(channel, result.root);
        const allowed = mode === "slow";
        const mounted = await sandboxSpace(auth).then(s => s.kind === "org", () => false);
        const name = result.call.latest.includes("Alice"), email = result.call.latest.toLowerCase().includes(f.email("alice"));
        f.check(name && !email && (mode === "restricted" || stalled), mode + " display name without unverified email");
        f.check(mounted === allowed && result.call.tools.includes("list_team_members") === allowed &&
          result.posts.some(p => p.channel === channel && !f.ephemeral.includes(p)) === allowed &&
          (allowed || result.posts.some(p => p.channel === f.rooms.dm)), mode + " audience governs mounts, directory and delivery");
        const pages = f.calls.slice(before);
        t.log(JSON.stringify({ mode, name, email, mounted, elapsed: Date.now() - start, requests: pages.length, pending: pages.filter(p => !p.status).length }));
        // The short email deadline may return while the final directory page is finishing.
        await until(mode + " pending directory calls", () => f.calls.slice(before).every(p => !!p.status), f.signal, 4_000);
        const finished = f.calls.slice(before);
        t.log(JSON.stringify({ drained: mode, elapsed: Date.now() - start, requests: finished.length }));
        f.check(finished.every(p => !!p.status), mode + " in-flight cleanup");
      }
      f.profiles.get(people.at(-1)!)!.is_restricted = false;
      for (const repeat of [true, false]) {
        let pages = 0, breaker = false;
        f.before = async op => {
          if (op === "conversations.members" && ++pages > 25) {
            breaker = true;
            f.faults.set(op, [{ error: "fixture_breaker" }]);
          }
        };
        f.cursor = op => op === "conversations.members" ? repeat ? "200" : String(pages) : undefined;
        const probe = await measure(repeat ? "repeating cursor" : "unbounded distinct cursors");
        f.check(probe.audience === "unknown", "incomplete roster fails closed");
        f.check(!breaker, "G2 verification stops before the fixture breaker " + (repeat ? "repeated" : "unique"));
      }
      f.before = undefined;
      f.cursor = undefined;
      f.check(await verify(), "future verification not stuck behind old work", "public");
    });
  },
});
