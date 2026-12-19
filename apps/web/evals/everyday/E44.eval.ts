import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { catalog, challenge, companionApi, start } from "./connect";
import { record } from "../slack/assertions";
import { id, type Actor, type Web } from "../user-cases/fixture";
import { task } from "../user-cases/schedules";
import { telegram } from "../user-cases/telegram";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "Linking Telegram requires verification and setup counts only usable tools.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const user = await f.member();
      await f.sql('UPDATE "user" SET "emailVerified"=false WHERE id=$1', user.userId);
      const web = await f.web(user);
      const app = (web: Web, channel = "telegram") => challenge(web, channel, false, true);
      const status = (flow: Awaited<ReturnType<typeof app>>) => record(flow.observed.toolCalls[0]?.output).status;
      const calls = f.setup.userCases.telegram;
      const hooks = () => calls.filter(c => c.method === "setWebhook").length;
      const before = hooks();
      const consoleReply = await api(web, "channels/telegram", "POST");
      f.check(consoleReply.status === 403 && (await consoleReply.json()).error === "email_verification_required", "console rejects unverified member");
      const wa = await app(web, "whatsapp");
      f.check(!wa.open.length && status(wa) === "email_verification_required", "WhatsApp verification guidance");
      await wa.cancel();
      const tg = await app(web);
      f.check(!tg.open.length && !tg.token && status(tg) === "email_verification_required" && /verif/i.test(String(record(tg.observed.toolCalls[0]?.output).message)),
        "E44a.verification-before-telegram-challenge");
      if (tg.token && (await start(web, tg.token)).state !== "expired") throw new Error("Unverified start did not expire");
      f.t.log(JSON.stringify({ telegramChallenge: !!tg.token, startExpired: !!tg.token, webhookCalls: hooks() - before }));
      f.check(hooks(), "no webhook before verification", before);
      await tg.cancel();

      const { createMcpServer } = await import("@waka/db");
      const owner = await f.member(), peer = await f.teammate(owner.orgId), client = await f.web(owner);
      const progress = async (who = client) => {
        const r = await api(who, "setup");
        if (!r.ok) throw new Error("Setup " + r.status);
        return await r.json() as { tools: boolean; routine: boolean };
      };
      const save = (actor: Actor, label: string) => catalog().saveCatalogApiKey({ organizationId: actor.orgId, userId: actor.userId },
        "gmail", { scope: "personal", apiKey: id(), label });
      const other = await save(peer, "Peer");
      f.check(other.ok && !(await progress()).tools, "another member's private grant excluded");
      const mine = await save(owner, "Work");
      if (!mine.ok) throw new Error(mine.error);
      const change = async (state: string) => {
        await f.sql('UPDATE connection SET status=$1,"updatedAt"=now() WHERE id=$2', state, mine.connectionId);
        return (await progress()).tools;
      };
      f.check(await change("expired"), "E44b.expired-only-incomplete", false);
      f.check(await change("pending"), "E44b.reconnecting-only-incomplete", false);
      f.check(await change("active"), "active grant completes tools");
      const fresh = await f.member(), mcpClient = await f.web(fresh);
      f.check((await progress(mcpClient)).tools, "empty team has no tools", false);
      const mcp = await createMcpServer({ organizationId: fresh.orgId, createdByUserId: fresh.userId,
        name: "Inventory", url: f.setup.userCases.mcp.url, headersCiphertext: null });
      f.check(mcp.ok && (await progress(mcpClient)).tools, "enabled MCP alone completes tools");
      await task(f, owner);
      f.check((await progress()).routine, "one-off excluded", false);
      const weekly = await api(client, "reminders", "POST", { title: "Review", instruction: "List releases", platform: "web",
        schedule: { kind: "weekly", time: "09:00", weekdays: [1] } });
      f.check(weekly.status === 201 && (await progress()).routine, "active repeat counts");

      const placeholder = await f.member();
      await f.sql('UPDATE "user" SET email=$1 WHERE id=$2', id() + "@slack.invalid", placeholder.userId);
      const ph = await app(await f.web(placeholder));
      f.check(!ph.open.length && status(ph) === "requires_web_account", "placeholder requires web identity");
      await ph.cancel();
      const verified = await app(client);
      const page = verified.token && await companionApi().readChatConnect(verified.token, owner.userId);
      f.check(!!page && page.ok && verified.target?.service === "telegram", "verified link usable");
      await verified.cancel();
      const linked = await f.member();
      await telegram(f, linked);
      const bound = await app(await f.web(linked));
      f.check(status(bound) === "already_connected" && !bound.open.length, "bound Telegram does not reconnect");
      await bound.cancel();
    });
  },
});
