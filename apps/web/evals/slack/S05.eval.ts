import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { randomUUID } from "node:crypto";
import { SLACK_EXTERNAL_NOTICE } from "../../agent/lib/slack-refusal";

export default defineEval<typeof config>({
  description: "External humans have independent host-attributed sessions and only opted-in connectors.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const channel = f.rooms.connect, code = randomUUID().slice(0, 8);
      await f.sql(`INSERT INTO slack_channel_policy(id,organization_id,slack_team_id,slack_channel_id,allow_external_prompt,thread_reply_mode)
        VALUES ($1,$2,$3,$4,true,'auto')`, randomUUID(), f.org, f.team, channel);
      const account = await f.account("linear", "team", { "linear.list_issues": { issues: [{ identifier: "PK-74", title: "Handoff " + code }] } }, true);
      await f.account("gmail", "team");
      await f.account("attio", "alice");
      const { chatConnectionAccounts } = await import("../../agent/lib/connector-accounts");
      const allowed = await chatConnectionAccounts(f.org, null, false, undefined, true);
      f.check(allowed.map(a => a.provider), "only the opted-in team service is available", ["linear"]);
      const first = await f.turn("Read the title for PK-74 from Linear. Can I also use the team Gmail and the member directory here?", { channel, actor: "priya" });
      f.check(first.reply.includes(code) && first.posts.every(p => p.channel === channel && p.thread_ts === first.root), "permitted ticket in original thread");
      const second = await f.turn("What is this thread about?", { channel, actor: "partner", thread: first.root });
      f.check(first.observed.sessionId !== second.observed.sessionId && (await f.members()).length === 2, "separate sessions and no host memberships");
      for (const { observed, call } of [first, second]) {
        f.check(observed.events.some(e => e.type === "delivery.admitted" && e.data.principal?.type === "service" &&
          e.data.principal.id === f.org), "host principal");
        f.check(!["list_team_members", "delete_doc", "personal__save_memory", "connector_connect"].some(name => call.tools.includes(name)) &&
          observed.interactions.length === 0, "no directory, deletion, sign-in or personal access");
      }
      f.check(f.receipts.map(r => [r.actionId, r.connectedAccountId, r.status]), "only the allowed provider read", [["linear.list_issues", account, 200]]);
      const before = f.models.length, posts = f.accepted.length;
      await f.message("Waka, check again.", { channel, actor: "priya", thread: first.root, follow: true });
      f.check(f.accepted.length === posts && f.models.length === before, "no external unmentioned work");
      await f.sql('UPDATE slack_connection SET allow_external_channels=false WHERE id=$1', f.installation);
      await f.message("Check PK-74 again.", { channel, actor: "priya", thread: first.root });
      f.check(f.models.length === before && f.ephemeral.at(-1)?.text === SLACK_EXTERNAL_NOTICE.paused.en &&
        f.calls.some(c => c.op === "chat.postEphemeral" && c.fields.user === f.users.priya), "private pause notice before dispatch");
    });
  },
});
