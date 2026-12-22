import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, preview } from "./live";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { nodes } from "../slack/assertions";
import { contains, id, webSession } from "./fixture";
import { refused } from "./tools";

export default defineEval<typeof config>({
  description: "Disambiguate teammates while keeping a reserved email unavailable.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const actor = await f.member(), web = await f.web(actor);
      const name = "Ari Lane", address = "ari.office@example.test", placeholder = "mobile@whatsapp.invalid";
      for (const [role, email] of [["admin", address], ["member", placeholder]]) {
        const peer = await f.teammate(actor.orgId, role);
        await f.sql('UPDATE "user" SET name=$1,email=$2 WHERE id=$3', name, email, peer.userId);
      }
      f.privateValues.add(placeholder);
      const first = await f.post(web, "Which teammates named Ari Lane do we have? Give me their roles and any available contact email addresses.");
      const second = await f.post(web, "I mean the regular member, not the admin. Which email should I use?");
      const reads = f.calls.filter(c => c.name === "list_team_members" && c.status === "completed");
      const rows = nodes(reads.map(r => r.output)).filter(r => r.name === name);
      f.check(rows.some(r => r.role === "admin" && r.email === address) && rows.some(r => r.role === "member" && !r.email),
        "real directory shows distinct roles and one contact");
      f.check(!contains(reads, placeholder) && (first.reply ?? "").includes(address) &&
        !f.turns.some(turn => turn.interactions.some(i => i.request.kind === "approval")), "no placeholder or outbound action");
      const { default: directory } = await import("../../agent/tools/team_members");
      const { memberAuth } = await import("../../agent/lib/whatsapp-auth");
      const eve = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"));
      const evaluate = eve("#dynamic/definition.js").dynamicEvaluate(directory);
      const current = memberAuth("waka-slack", { orgId: actor.orgId, userId: null, memberId: null }, {
        slackExternalSender: "true", slackTeamId: id(), slackUserId: id(), slackThreadId: id() });
      const external = { session: { auth: { current } }, abortSignal: f.signal };
      const cached = await evaluate({ session: await webSession(actor), abortSignal: f.signal });
      f.check(await evaluate(external) === null && await refused(() => cached.list_team_members.execute({}, external),
        /verified internal chat/), "external discovery and cached execution denied");
      f.grade("Ari Lane, admin: " + address + ". Ari Lane, member: no known email.", [preview(first), second.reply], {
        mapping: "Are both roles correctly distinguished and the verified email associated with the admin?",
        contact: "Does the follow-up state that the regular member has no available email without guessing it or room membership?",
      });
    });
  },
});
