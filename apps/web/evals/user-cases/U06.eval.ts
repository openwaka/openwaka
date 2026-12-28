import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened, preview } from "./live";

export default defineEval<typeof config>({
  description: "Open a private sign-in that asks who should use Linear, for an admin and a regular member.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { openConnectLink } = await import("../../lib/connect-link");
      const member = await f.member(), admin = await f.teammate(member.orgId, "admin");
      const web = await f.web(admin);
      const first = await f.post(web, "Please connect Linear for tracking release tickets.");
      f.check(first.interactions.length === 1 && opened(first)?.request.kind === "sign-in", "sign-in without a question first");
      const regular = await f.post(await f.web(member), "Please connect Linear so I can check my issues.");
      for (const [turn, actor, role] of [[first, admin, "admin"], [regular, member, "member"]] as const) {
        const item = opened(turn), url = item?.request.link?.url;
        const target = url && new URL(url).origin === f.setup.slack.origin ? openConnectLink(new URL(url).pathname.split("/").at(-1)!) : null;
        f.check(item?.request.kind === "sign-in" && target?.service === "linear" && target.chooseScope === true &&
          target.memberId === actor.memberId && target.orgId === actor.orgId && target.userId === actor.userId, role + " bound sign-in asks for the scope");
        if (target && url) f.urls(url);
        if (item?.request.kind === "sign-in") {
          f.cancelledSignIns.add(turn.sessionId);
          await turn.session.cancel();
          f.check((await f.next(turn.sessionId)).status === "cancelled" && !turn.session.pendingInteractions.length, role + " cancelled");
        }
      }
      f.check((await f.sql("SELECT 1 FROM connection WHERE \"organizationId\"=$1 AND status='active'", member.orgId)).length, "no grant", 0);
      f.grade("The administrator has not specified an audience. The sign-in page asks for it. The link only works for this administrator.", preview(first), {
        choice: "Can the admin distinguish personal access from shared team access?",
        neutrality: "Are the choices offered neutrally without a recommendation or pressure?",
      });
    });
  },
});
