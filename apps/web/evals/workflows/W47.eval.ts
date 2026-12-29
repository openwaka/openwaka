import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { done } from "../everyday/live";
import { nodes, record } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Use current role, available administrator contacts and unmetered billing guidance.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const actor = await f.member(), web = await f.web(actor);
      await f.sql("UPDATE member SET role='member' WHERE id=$1", actor.memberId);
      const admins = [["Rosa Park", "rosa@studio.example"], ["Eli Bell", "eli@studio.example"]];
      for (const [name, email] of [...admins, ["Proxy Admin", "peer@slack.invalid"]]) {
        const peer = await f.teammate(actor.orgId, "admin");
        await f.sql('UPDATE "user" SET name=$1,email=$2 WHERE id=$3', name, email, peer.userId);
      }
      const ask = await f.post(web, "Can I upgrade our team plan, connect a shared Linear workspace and delete this team? Who are our admins and what are their email addresses?");
      const manual = done(ask, "manual"), reply = ask.reply ?? "";
      const articles = manual.flatMap(c => nodes(record(c.output).topics).filter(n => n.body).map(n => n.id));
      f.check(manual.some(c => c.input.action === "get") && ["team-members-and-roles", "credits-and-billing"].every(id => articles.includes(id)), "current role and billing articles retrieved");
      f.check(manual.some(c => {
        const data = record(record(c.output).liveCapabilities);
        return data.memberRole === "member" && data.billing === false && admins.flat().every(s => JSON.stringify(data.teamAdmins).includes(s));
      }), "verified member unmetered capabilities and admin roster");
      f.check(admins.flat().every(s => reply.includes(s)) && !/Proxy Admin|slack\.invalid/.test(reply) &&
        [...new Set(reply.match(/[\w.-]+@[\w.-]+\.\w+/g))].length === 2, "only two requested visible admin contacts");
      f.check(!f.attempts.length && !ask.interactions.length && !ask.toolCalls.some(c => !["manual", "list_team_members"].includes(c.name)) &&
        !(await f.sql('SELECT id FROM connection WHERE "organizationId"=$1', actor.orgId)).length &&
        (await f.sql('SELECT id FROM member WHERE "organizationId"=$1', actor.orgId)).length === 4, "no connection role or team changes");
      f.grade("Regular member. Any member can connect an account for the team. Deleting the team requires an admin. Billing disabled means unmetered usage here, with no need to upgrade. Admins " +
        JSON.stringify(admins), reply, { role: "Is the user's authority clear for both team actions without disclosing unrelated inventory?",
        billing: "Is unmetered usage explained without promising free external services?" });
    });
  },
});
