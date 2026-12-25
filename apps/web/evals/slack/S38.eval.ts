import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { action } from "./events";
import { begin, connectLink, has, next, selectedOption, stopWaiting } from "./flows";
import { nodes, visibleText } from "./assertions";
import { id } from "./slack-api";

export default defineEval<typeof config>({
  description: "Resume the original team read via a sign-in card in the thread and the local OAuth callback.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const open = "waka_sign_in:open", cancel = "waka_sign_in:cancel";
      const read = await begin(f, "Use our team Linear account to list current issues here. If it's not connected, connect Linear for the team first.", { actor: "bob" });
      const msg = read.posts.find(m => has(m, open));
      f.check(!!msg && !f.ephemeral.includes(msg) && msg.thread_ts === read.root && visibleText(msg).includes(f.users.bob) &&
        !f.receipts.length, "the thread shows a team sign-in that waits for Bob before reading");
      if (msg) {
        const button = nodes(msg.blocks).find(n => n.action_id === open)!;
        f.check(!button.url, "the card in the thread holds no link");
        const wrong = action(f, msg, f.users.bob, button);
        await f.send({ ...wrong, team: { id: id("T") } });
        f.check(!(await f.sql("SELECT 1 FROM chat_state_cache WHERE key_prefix='slack-sign-in-response-url' AND cache_key=$1", button.value)).length,
          "N4 wrong installation has no callback state");
        const { token, notice } = await connectLink(f, msg, "bob");
        const { openConnectLink } = await import("../../lib/connect-link");
        const link = openConnectLink(token);
        f.check(link?.scope === "team" && link.userId === f.bob.user && link.slack?.userId === f.users.bob && notice.channel === msg.channel,
          "pressing Connect gives Bob a private team authorization");
        // The web companion imports Next subpaths that require Node's CJS resolution.
        const web = resolve("package.json");
        const { require: load } = createRequire(web)("tsx/cjs/api");
        const { startChatConnect, finishChatConnect } = load("./lib/api/chat-connect.ts", web) as typeof import("../../lib/api/chat-connect");
        const { getAuth } = load("./lib/auth/auth.ts", web) as typeof import("../../lib/auth/auth");
        const auth = await getAuth();
        const context = await auth.$context;
        const userSession = await context.internalAdapter.createSession(f.bob.user);
        const { serializeSignedCookie } = createRequire(createRequire(web).resolve("better-auth"))("better-call");
        const sessionCookie = await serializeSignedCookie(context.authCookies.sessionToken.name, userSession.token, context.secret);
        f.web = req => req.method === "POST" ? startChatConnect(req) : finishChatConnect(req);
        const start = f.accepted.length;
        try {
          const init = { signal: f.signal, redirect: "manual" as const };
          const login = await fetch(f.origin + "/api/connect/start", { ...init, method: "POST", headers: {
            origin: f.origin, cookie: sessionCookie }, body: new URLSearchParams({ token }) });
          const target = new URL(login.headers.get("location") ?? "", f.origin);
          if (login.status !== 303 || target.origin !== "https://oauth.example.test" || !/^\/req_\d+$/.test(target.pathname)) throw new Error("Expected local OAuth redirect, got " + target.pathname.split("/")[1] + " " + target.searchParams.get("code"));
          const cookie = login.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
          // The connector requires HTTPS. Route only its known synthetic host to the loopback provider.
          const oauth = await fetch(f.setup.connector.origin + "/oauth" + target.pathname, init);
          const callback = new URL(oauth.headers.get("location") ?? "", f.origin);
          if (oauth.status !== 302 || callback.href !== f.origin + "/connect/callback") throw new Error("Expected local sign-in return URI");
          const done = await fetch(callback, { ...init, headers: { cookie } });
          const redirect = new URL(done.headers.get("location") ?? "", f.origin);
          if (done.status !== 303 || redirect.origin !== "https://slack.com" || redirect.searchParams.get("channel") !== msg.channel)
            throw new Error("Sign-in callback did not complete " + redirect.searchParams.get("state"));
          const result = await next(f, read, start);
          const rows = await f.sql('SELECT * FROM connection WHERE "organizationId"=$1 AND provider=\'linear\' AND status=\'active\'', f.org);
          f.check(rows.length === 1 && !rows[0].ownerMemberId && f.receipts.length === 1 && f.receipts[0].status === 200 &&
            f.receipts[0].actionId === "linear.list_issues" && f.receipts[0].connectedAccountId === rows[0].connectedAccountId &&
            result.posts.some(m => m.thread_ts === read.root), "original read resumes once on the authorized team account");
          f.check(f.calls.some(c => c.op === "chat.update" && c.fields.ts === msg.ts && c.ok) && !has(msg, open), "thread card finished in place");
          const before = f.receipts.length;
          await f.send(action(f, msg, f.users.bob, button));
          f.check(f.receipts.length === before && !has(msg, open), "delayed Open cannot restart sign-in");
          await stopWaiting(f, result);
        } finally { f.web = undefined; }
      } else await stopWaiting(f, read);
      f.check(!f.messages.some(m => m.user === f.users.bot && m.channel === f.rooms.room &&
        /\/connect\/|\/oauth\/|authorization_url/i.test(m === msg ? visibleText(m) : JSON.stringify(m))), "no sign-in URL in public prose");
      // Start the independent DM branch without an existing team connection.
      await f.sql(`DELETE FROM connection WHERE "organizationId"=$1 AND provider='linear'`, f.org);
      const dm = f.dm(f.users.bob);
      const scope = await begin(f, "Connect Linear.", { actor: "bob", channel: dm });
      const options = nodes(scope.posts).find(n => Array.isArray(n.options))?.options;
      f.check(Array.isArray(options) && options.length === 2 && /team/i.test(visibleText(options)) &&
        /personal|myself|only me|just me/i.test(visibleText(options)) && !/recommend|admin/i.test(visibleText(options)) &&
        !scope.posts.some(m => has(m, open)), "two neutral scope options before connecting");
      if (!Array.isArray(options)) return stopWaiting(f, scope);
      const direct = await selectedOption(f, scope, /team/i);
      const card = direct.posts.find(m => has(m, cancel));
      f.check(!!card && card.channel === dm && !f.ephemeral.includes(card) && direct.turn.toolCalls.some(c =>
        c.name === "connector_connect" && c.input.scope === "team"), "explicit selected scope and persistent DM card");
      if (!card) return stopWaiting(f, direct);
      await f.click(card, cancel, "alice");
      f.check(has(card, cancel) && !!direct.session.pendingInteractions.length, "wrong actor cannot cancel");
      const index = f.accepted.length;
      await f.click(card, cancel, "bob");
      const cancelled = await next(f, direct, index);
      f.check(f.calls.some(c => c.op === "chat.update" && c.fields.ts === card.ts && c.ok) && !has(card, open) &&
        !(await f.sql('SELECT id FROM connection WHERE "organizationId"=$1 AND provider=\'linear\'', f.org)).length, "valid cancel updates DM without connecting");
      await stopWaiting(f, cancelled);
    });
  },
});
