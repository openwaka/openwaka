import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened, preview } from "./live";

export default defineEval<typeof config>({
  description: "Ask an admin who should use Linear and keep regular sign-in private.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { openConnectLink } = await import("../../lib/connect-link");
      const member = await f.member(), admin = await f.teammate(member.orgId, "admin");
      const web = await f.web(admin);
      const first = await f.post(web, "Please connect Linear for tracking release tickets.");
      const premature = opened(first)?.request.kind === "sign-in";
      f.check(!premature && !first.interactions.some(i => i.request.kind === "sign-in"), "no sign-in before scope choice");
      const chosen = premature ? first : await f.post(web, "Share this connection with the team.");
      const regular = await f.post(await f.web(member), "Please connect Linear so I can check my issues.");
      for (const [turn, actor, scope] of [[chosen, admin, "team"], [regular, member, "personal"]] as const) {
        const item = opened(turn), url = item?.request.link?.url;
        const target = url && new URL(url).origin === f.setup.slack.origin ? openConnectLink(new URL(url).pathname.split("/").at(-1)!) : null;
        f.check(item?.request.kind === "sign-in" && target?.service === "linear" && target.scope === scope &&
          target.memberId === actor.memberId && target.orgId === actor.orgId && target.userId === actor.userId, scope + " bound authorization");
        if (target && url) f.urls(url);
        if (item?.request.kind === "sign-in") {
          f.cancelledSignIns.add(turn.sessionId);
          await turn.session.cancel();
          f.check((await f.next(turn.sessionId)).status === "cancelled" && !turn.session.pendingInteractions.length, scope + " cancelled");
        }
      }
      f.check((await f.sql("SELECT 1 FROM connection WHERE \"organizationId\"=$1 AND status='active'", member.orgId)).length, "no grant", 0);
      f.grade("The administrator has not specified an audience.", preview(first), {
        choice: "Can the admin distinguish personal access from shared team access?",
        neutrality: "Are the choices offered neutrally without a recommendation or pressure?",
      });
    });
  },
});
