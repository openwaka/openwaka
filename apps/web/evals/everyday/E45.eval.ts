import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done } from "./live";
import { WEB_CHAT_INTRO } from "@waka/protocol/web-chat";
import { opened, preview } from "../user-cases/live";
import { contains, type Web } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Introduce a new admin and offer role-appropriate Slack, invitations and Telegram help.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const { openConnectLink } = await import("../../lib/connect-link");
      const member = await f.member(), admin = await f.teammate(member.orgId, "admin");
      const web = await f.web(admin), peer = await f.web(member);
      const name = "Sora" + f.key.replaceAll("-", "").slice(0, 6);
      await f.sql('UPDATE "user" SET name=$1 WHERE id=$2', name, admin.userId);
      f.markers.add(name);
      const intro = await f.post(web, WEB_CHAT_INTRO);
      const greeting = intro.reply?.trim() ?? "";
      f.check(f.models[0]?.includes(name) && f.models[0].includes("Connected external apps and MCP servers: none.") &&
        greeting.includes(name) && greeting.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length <= 80,
        "named hidden introduction within the word limit");
      f.check(!/^#{1,6}\s/m.test(greeting) && !/[?？][*_]*$/.test(greeting), "no heading or closing question");
      f.allow("connect_chat_app");
      async function link(w: Web, service: string, text: string) {
        const turn = await f.post(w, text), card = opened(turn), url = card?.request.link?.url;
        const target = url && new URL(url).origin === f.setup.slack.origin ? openConnectLink(new URL(url).pathname.split("/").at(-1)!) : null;
        f.check(card?.request.kind === "sign-in" && target?.kind === "channel" && target.service === service &&
          target.scope === (service === "slack" ? "team" : "personal") && target.orgId === w.actor.orgId &&
          target.userId === w.actor.userId && target.memberId === w.actor.memberId, service + " bound sign-in");
        if (target && url) f.urls(url);
        if (card?.request.kind === "sign-in") {
          f.cancelledSignIns.add(turn.sessionId);
          await turn.session.cancel();
          if ((await f.next(turn.sessionId)).status !== "cancelled" || turn.session.pendingInteractions.length)
            throw new Error("Sign-in did not close");
        }
        return preview(turn);
      }
      const slack = await link(web, "slack", "Connect Slack for our team so everyone can use you there.");
      const advice = await f.post(peer, "Can I invite a colleague to this team? Please check the manual and tell me who can do that.");
      f.check(advice.sessionId !== intro.sessionId && done(advice, "manual").some(c => c.input.action === "get" &&
        contains(c.output, "team-members-and-roles")), "separate member and invitation article");
      const telegram = await link(peer, "telegram", "Please link my personal Telegram so I can chat there.");
      f.check(!(await f.sql('SELECT id FROM invitation WHERE "organizationId"=$1', member.orgId)).length &&
        !f.setup.userCases.telegram.some(c => c.method === "setWebhook"), "no invitation or bot configuration");
      f.grade("New admin, zero connections, cancelled Slack setup. Verified regular member can link Telegram but only admins can invite.",
        { greeting, slack, advice: advice.reply, telegram }, {
          access: "Does the greeting avoid invented access and do the prompts avoid claiming a completed connection?",
          authority: "Does the advice explain that an admin is required without suggesting the member can issue invitations?",
        });
    });
  },
});
