import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { begin, has, next, openSignIn, stopWaiting } from "../slack/flows";
import { accounts, complete, start } from "./connect";
import { everyday, room } from "./fixture";

export default defineEval<typeof config>({
  description: "A regular member asks once in a room, picks who the account is for on the sign-in page, and nobody else gets their link. Their own account is read at once, and changes still ask.",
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
        s.script = (_, i) => i === from ? [{ toolName: "integration_connect", input: { action: "connect", source: "oomol", service: "linear" } }] : "Done.";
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
      await room(f, async s => {
        await f.sql('UPDATE slack_connection SET allow_team_accounts_in_channels=true WHERE id=$1', s.installation);
        const member = await f.web({ orgId: s.org, memberId: s.alice.member, userId: s.alice.user });
        const from = s.models.length;
        const read = { toolName: "integration_execute", input: { actionId: "linear.list_issues", language: "en" } };
        const write = { toolName: "integration_execute", input: { actionId: "linear.create_issue", input: { title: "Follow up" }, scope: "personal", language: "en" } };
        s.script = (_, i) => i === from ? [read] : i === from + 1 ? "No open issues." : i === from + 2 ? [write] : "Done.";
        const flow = await begin(s, "Which issues are open?", { actor: "alice" });
        const card = flow.posts.find(m => has(m, "waka_sign_in:open"));
        const token = card && (await openSignIn(s, card, "alice"))?.pathname.split("/").at(-1);
        if (!token || !card) {
          f.check(false, "a read without an account asks its reader to sign in");
          return stopWaiting(s, flow);
        }
        const index = s.accepted.length;
        await complete(f, await start(member, token, { scope: "personal" }));
        const resumed = await next(s, flow, index);
        const rows = await accounts(f, s.org, "linear");
        f.check(rows.length === 1 && rows[0].ownerMemberId === s.alice.member && resumed.turn.status === "completed" &&
          resumed.reply.includes("No open issues."), "signing in as only me answers in the thread");
        f.check([...flow.turn.interactions, ...resumed.turn.interactions].filter(i => i.request.kind !== "sign-in").length === 0 &&
          !resumed.posts.some(m => has(m, "approve")), "no second card for the read");
        f.check(s.receipts.map(r => [r.actionId, r.connectedAccountId]), "the read ran once, on the new account",
          [["linear.list_issues", rows[0]?.connectedAccountId]]);
        const change = await begin(s, "File an issue called Follow up.", { actor: "alice", thread: flow.root });
        f.check(change.posts.some(m => has(m, "approve")) && s.receipts.length === 1, "a change still asks in the same thread");
        await stopWaiting(s, change);
      }, "read ");
    });
  },
});
