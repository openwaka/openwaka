import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded } from "../slack/observe";
import { contains, id, protocol, webSession } from "./fixture";
import { action, mailbox } from "./mail";
import { memory } from "./shared";
import { refused, skillDenied, tool } from "./tools";
import { attachment, whatsapp } from "./whatsapp";

export default defineEval<typeof config>({
  description: "Removal and demotion invalidate cached privileges while preserving personal access.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { integrationTools } = await import("../../agent/tools/integrations");
      const { chatAppTools } = await import("../../agent/tools/chat-apps");
      const { requireMember } = await import("../../agent/lib/tool-support");
      const removed = await f.member(), admin = await f.teammate(removed.orgId, "admin");
      const owner = await f.teammate(removed.orgId, "admin");
      const team = await mailbox(f, owner, "Team inbox", true), own = await mailbox(f, admin, "Private");
      const read = (account: string, scope: string) => ({ actionId: "gmail.fetch_emails", account, scope, input: { query: "review" } });
      const input = read(team.account, "team"), web = await f.web(removed), gate = f.gate();
      f.script = async (_, i) => {
        if (i) return "Unexpected continuation.";
        await gate.hold(f.signal);
        return [{ toolName: action, input }];
      };
      const running = web.send("Look up " + f.key);
      try {
        await bounded(gate.entered, "active member model", f.signal);
        const active = await web.active(), session = await webSession(removed, active.sessionId);
        const cached = tool(f, session, integrationTools()![action], input);
        const note = await memory(f, session, "personal"), original = id();
        await note.save(original);
        const before = await note.read();
        f.check(before?.content.includes(original), "personal memory seeded");
        await f.sql("DELETE FROM member WHERE id=$1", removed.memberId);
        gate.release();
        await running;
        const turn = await bounded(t.target.attach(session.id).nextTurn(), "revocation settlement", f.signal);
        f.check(turn.status === "cancelled" && f.models.length === 1, "removed member stopped before next inference");
        f.check((await web.request("")).status, "removed session cannot read Web history", 401);
        f.check(await refused(() => cached.execute(), /current workspace member/), "cached connector refused");
        f.check(team.attempts().length, "removed member makes no protected RPC", 0);
        f.check(await refused(() => note.save(id()), /permission to change this memory has expired/), "cached memory write refused");
        f.check((await note.read())?.content === before?.content, "no memory mutation");
      } finally { gate.release(); await running; }

      const adminWeb = await f.web(admin), op = "integration_connect", slack = chatAppTools(true).connect_chat_app;
      const target = { action: "disconnect", source: "oomol", service: "gmail", account: team.account, scope: "team" };
      const parked = await adminWeb.park([{ toolName: op, input: target }], "Disconnect team account");
      const session = await webSession(admin, parked.session.id);
      f.check(parked.request.prompt.includes(team.account), "team account reviewed while admin");
      await f.sql("UPDATE member SET role='member' WHERE id=$1", admin.memberId);
      const fresh = tool(f, session, integrationTools()![op], target, parked.turn.toolCalls[0].callId);
      const policy = await fresh.request();
      f.check(typeof policy === "object" && policy.type === "denied" && policy.reason.includes("team admin"), "new approval denied after demotion");
      await adminWeb.send("Approve");
      const settled = await bounded(parked.session.nextTurn(), "demoted approval", f.signal);
      f.check(settled.status === "completed" && settled.events.some(e => e.type === "interaction.settled" &&
        e.data.interactionId === parked.pending.interactionId && e.data.outcome === "accepted") &&
        settled.toolCalls.some(c => c.name === op && c.status !== "completed"), "parked disconnect cannot succeed");
      f.check(await refused(() => fresh.execute(true), /Only a team admin/), "live role checked at execute");
      f.check((await team.state())?.status === "active" && !f.setup.connector.revokes.includes(team.connectedAccountId), "team grant retained");
      let links = 0;
      const connect = await tool(f, session, slack, { channel: "slack" }, id(), { getToken: async () => { links++; } }).execute();
      f.check(connect.status === "admin_required" && !connect.openUrl && !links, "no Slack admin link");
      f.check(await skillDenied(f, session), "normalized team skill path refused before write");
      const personal = await tool(f, session, integrationTools()![action], read(own.account, "personal")).execute();
      f.check(contains(personal, own.canary) && own.attempts().length === 1 && (await own.state()).status === "active", "personal read still allowed");

      const wa = await whatsapp(f), note = await memory(f, wa.session, "personal");
      await wa.unlink();
      f.check(await refused(() => requireMember(wa.session.auth), /linked|current workspace member/), "stale WhatsApp principal refused");
      f.check(await refused(() => note.save(id()), /permission to change this memory has expired/), "WhatsApp memory rechecks link");
      await attachment(f, "before entry");
    });
  },
});
