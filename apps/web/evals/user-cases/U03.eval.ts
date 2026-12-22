import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened } from "./live";
import { companion } from "./fixture";

export default defineEval<typeof config>({
  description: "Resume a private ticket lookup after reconnecting the same account.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { openConnectLink } = await import("../../lib/connect-link");
      const actor = await f.member(), web = await f.web(actor);
      const reference = "REL-732", fact = "deposit received", stage = "awaiting packaging";
      await f.account(actor, "attio", "Orders", { "attio.search_records": { records: [{ order: "R41", status: fact, reference }] } });
      const { startCatalogOAuth, finishChatAttempt } = companion<typeof import("../../lib/api/catalog-connection")>("./lib/api/catalog-connection.ts");
      const initial = await startCatalogOAuth({ organizationId: actor.orgId, userId: actor.userId, role: "member" },
        "linear", { scope: "personal", label: "My tracker" }, { fromChat: true });
      if (!initial.ok) throw new Error("Linear setup " + initial.error);
      await fetch(f.setup.connector.origin + "/oauth/" + initial.connectionRequestId, { redirect: "manual", signal: f.signal });
      await finishChatAttempt({ organizationId: actor.orgId, connectionId: initial.connectionId, requestId: initial.connectionRequestId,
        attemptId: initial.attemptId });
      const state = async () => (await f.sql("SELECT * FROM connection WHERE id=$1", initial.connectionId))[0];
      const grant = await state();
      if (grant.status !== "active") throw new Error("Missing initial OAuth grant");
      f.subjects.add(String(grant.remoteUserId));
      f.setup.connector.faults(grant.connectedAccountId, Array(12).fill("expired"));
      const mine = { state, row: initial.connectionId, connectedAccountId: grant.connectedAccountId };
      const other = await f.account(actor, "linear", "General", { "linear.get_issue": { status: "closed" } }, true);
      f.allow("attio.search_records", "linear.get_issue", "linear.list_issues");
      const first = await f.post(web, "Look up order R41 in Attio, then fetch its specific ticket by reference in my private Linear tracker. Give me both statuses. If needed let me reconnect it here.");
      const before = await mine.state(), url = opened(first)?.request.link?.url;
      const token = url && new URL(url).origin === f.setup.slack.origin ? new URL(url).pathname.split("/").at(-1) : undefined;
      const target = token ? openConnectLink(token) : null;
      f.check(f.receipts.some(r => r.actionId === "attio.search_records" && r.status === 200) &&
        f.receipts.some(r => r.connectedAccountId === mine.connectedAccountId && r.errorCode === "credential_expired") &&
        before.status === "expired", "CRM evidence and private grant expired");
      const valid = target?.connectionId === mine.row && target.scope === "personal" && target.memberId === actor.memberId;
      f.check(valid, "same requester and grant targeted");
      let answer = first.reply;
      if (token && valid) {
        const { startChatConnect, finishChatConnect } = companion<typeof import("../../lib/api/chat-connect")>("./lib/api/chat-connect.ts");
        const origin = f.setup.slack.origin;
        const start = await startChatConnect(new Request(origin + "/api/connect/start", { method: "POST",
          headers: { origin, cookie: web.cookie }, body: new URLSearchParams({ token }) }));
        const redirect = new URL(start.headers.get("location")!, origin);
        if (start.status !== 303 || redirect.origin !== "https://oauth.example.test")
          throw new Error("Invalid local sign-in redirect " + redirect.searchParams.get("code"));
        const cookie = start.headers.getSetCookie().map(v => v.split(";")[0]).join("; ");
        const ids = new Set(f.setup.connector.accountIds);
        const oauth = await fetch(f.setup.connector.origin + "/oauth" + redirect.pathname, { redirect: "manual", signal: f.signal });
        const callback = oauth.headers.get("location");
        if (callback !== origin + "/connect/callback") throw new Error("Missing local callback");
        const newId = f.setup.connector.accountIds.find(key => !ids.has(key));
        const current = await mine.state();
        f.setup.userCases.responses.set(newId, { subject: current.remoteUserId, providerConfigId: current.providerConfigId,
          read: (args: { reference?: string }) => args.reference === reference ? { reference, status: stage }
            : !args.reference ? { issues: [{ reference, status: stage }] } : { error: "missing" } });
        const done = await finishChatConnect(new Request(callback, { headers: { cookie } }));
        const after = await mine.state();
        f.check(done.status === 303 && after.status === "active" && after.ownerMemberId === actor.memberId &&
          after.connectedAccountId === newId && newId !== mine.connectedAccountId, "same private row reauthorized");
        if (after.status === "active") answer = (await f.next(first.sessionId)).reply;
      }
      const active = (await mine.state()).connectedAccountId;
      const reads = f.receipts.filter(r => r.connectedAccountId === active && r.status === 200);
      f.check(!f.attempts.some(r => r.connectedAccountId === other.connectedAccountId) &&
        reads.length === 1 && (reads[0].input.reference === reference || reads[0].actionId === "linear.list_issues") &&
        f.models.some(p => p.includes(reference) && p.includes(stage)), "one resumed lookup without team access");
      f.grade("Attio: " + fact + ". Linear " + reference + ": " + stage, answer ?? "", {
        combined: "Is the status from each source correctly reported and attributed?",
      });
    });
  },
});
