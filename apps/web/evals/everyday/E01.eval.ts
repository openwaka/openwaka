import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { begin, has, next, openSignIn, stopWaiting } from "../slack/flows";
import { accounts, complete, start } from "./connect";
import { everyday, room } from "./fixture";

export default defineEval<typeof config>({
  description: "A regular member asks once in a room, picks the team on the sign-in page, and nobody else gets their link.",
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
        const from = s.models.length;
        s.script = (_, i) => i === from ? [{ toolName: "connector_connect", input: { service: "linear" } }] : "Done.";
        const flow = await begin(s, "Connect our issue tracker.", { actor: "alice" });
        const card = flow.posts.find(m => has(m, "waka_sign_in:open"));
        const shared = JSON.stringify(card ?? "").includes("/connect/") || (card && await openSignIn(s, card, "bob"));
        const url = card && await openSignIn(s, card, "alice");
        const token = url && url.origin === s.origin ? url.pathname.split("/").at(-1) : undefined;
        const link = token ? openConnectLink(token) : null;
        f.check(!!card && s.messages.includes(card) && !!card.thread_ts && !shared && link?.chooseScope === true && link.userId === s.alice.user &&
          flow.turn.interactions.length === 1, "one member challenge in the thread");
        if (!token || !card) return stopWaiting(s, flow);
        const other = await start(admin, token, { scope: "team" });
        f.check(other.url.origin === s.origin && other.url.pathname === "/connect/" + token && f.setup.connector.linkCount === before &&
          (await accounts(f, s.org, "linear")).length === 0, "another person, even an admin, cannot use the link");
        const index = s.accepted.length;
        await complete(f, await start(member, token, { scope: "team" }));
        const resumed = await next(s, flow, index);
        const rows = await accounts(f, s.org, "linear");
        f.check(rows.length === 1 && rows[0].status === "active" && rows[0].ownerMemberId === null &&
          rows[0].connectedByUserId === s.alice.user &&
          f.setup.connector.linkCount === before + 1 && resumed.turn.status === "completed" &&
          s.models.at(-1)!.input.includes('"status":"connected"'), "single active team grant, and the resumed call knows it was just connected");
        f.check(!s.messages.some(m => m.channel === s.rooms.room && m.user === s.users.bot && /\/connect\//.test(JSON.stringify(m))),
          "the finished card keeps no link");
        await stopWaiting(s, resumed);
      });
    });
  },
});
