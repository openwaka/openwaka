import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { begin, click, has, next, stopWaiting } from "../slack/flows";
import { nodes } from "../slack/assertions";
import { accounts, complete, start } from "./connect";
import { everyday, room } from "./fixture";

export default defineEval<typeof config>({
  description: "A room member needs an admin handoff before a team OAuth connection.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      await room(f, async s => {
        const { openConnectLink } = await import("../../lib/connect-link");
        await f.sql('UPDATE slack_connection SET allow_team_accounts_in_channels=true WHERE id=$1', s.installation);
        const admin = await f.web({ orgId: s.org, memberId: s.bob.member, userId: s.bob.user });
        const member = await f.web({ orgId: s.org, memberId: s.alice.member, userId: s.alice.user });
        const before = f.setup.connector.linkCount;
        const connect = async (actor: "alice" | "bob") => {
          const from = s.models.length;
          s.script = (_, i) => i === from ? [{ toolName: "connector_connect", input: { service: "linear", scope: "team" } }] : "Done.";
          const flow = await begin(s, "Connect our issue tracker.", { actor });
          const card = flow.posts.find(m => has(m, "waka_sign_in:open"));
          const url = nodes(card?.blocks).find(n => n.action_id === "waka_sign_in:open")?.url;
          const token = url && new URL(String(url)).origin === s.origin ? new URL(String(url)).pathname.split("/").at(-1) : undefined;
          return { flow, card, token, link: token ? openConnectLink(token) : null,
            result: JSON.stringify(flow.turn.toolCalls.find(c => c.name === "connector_connect")?.output) };
        };
        const a = await connect("alice");
        f.check(!a.card && !a.token && !a.flow.turn.interactions.length && /admin/i.test(a.result), "member.admin-handoff-without-challenge");
        f.check(a.flow.turn.status === "completed" && !a.flow.session.pendingInteractions.length, "member turn settled without a pending sign-in");
        if (a.token) {
          const mine = await start(member, a.token), other = await start(admin, a.token);
          if (a.link?.userId !== s.alice.user || a.link.scope !== "team" || mine.state !== "admin_required" || other.state !== "admin_required")
            throw new Error("Unexpected redemption of a member challenge");
          f.t.log("Member and different admin both redirected to admin_required");
        }
        await stopWaiting(s, a.flow);
        f.check((await accounts(f, s.org, "linear")).length === 0 && f.setup.connector.linkCount === before, "member created no grant or provider link");
        const b = await connect("bob");
        f.check(!!b.card && s.messages.includes(b.card) && !!b.card.thread_ts && b.link?.scope === "team" && b.link.userId === s.bob.user &&
          b.flow.turn.interactions.length === 1, "one admin challenge in the thread");
        if (!b.token || !b.card) return stopWaiting(s, b.flow);
        await click(s, b.card, "waka_sign_in:open", "bob");
        await f.sql("UPDATE member SET role='member' WHERE id=$1", s.bob.member);
        f.check((await start(admin, b.token)).state, "stale admin role denied", "admin_required");
        await f.sql("UPDATE member SET role='admin' WHERE id=$1", s.bob.member);
        const index = s.accepted.length;
        await complete(f, await start(admin, b.token));
        const resumed = await next(s, b.flow, index);
        const rows = await accounts(f, s.org, "linear");
        f.check(rows.length === 1 && rows[0].status === "active" && rows[0].ownerMemberId === null &&
          f.setup.connector.linkCount === before + 1 && resumed.turn.status === "completed", "single active team grant and resume");
        f.check(!s.messages.some(m => m.channel === s.rooms.room && m.user === s.users.bot && /\/connect\//.test(JSON.stringify(m))),
          "the finished card keeps no link");
        await stopWaiting(s, resumed);
      });
    });
  },
});
