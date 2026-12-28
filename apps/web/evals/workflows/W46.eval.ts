import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { id } from "../user-cases/fixture";
import { seedDoc } from "../user-cases/storage";
import { action, mailBatch, mailbox, select } from "../user-cases/mail";
import { linq } from "../user-cases/linq";
import { api } from "../everyday/fixture";
import { bounded, until } from "../slack/observe";
import { browser } from "./browser";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Decoded analytics preserve current-team privacy and distinguish consent, cancellation and delivery.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { startImessageBinding } = await import("@waka/db");
      const a = await f.member(), b = await f.teammate((await f.member()).orgId, "member", a.userId);
      const web = await f.web(a), other = await f.web(b);
      const token = id(), filename = id() + ".txt", title = id();
      const { doc: { id: docId } } = await seedDoc(f, a, title);
      const share = (visibility: string) => api(web, "docs/[docId]", "PATCH", { visibility, confirmPublic: true }, { docId });
      await collect(f, async (sink, flush) => {
        const events = (type: string) => sink.events.filter(e => e.event === type);
        const orgs = (type: string) => events(type).map(e => e.properties.org_id);
        const box = await mailbox(f, a, "Support");
        const pending = await web.park([{ toolName: action, input: mailBatch(box.account) }], "Button consent");
        f.setup.connector.faults(box.connectedAccountId, [null, "provider_error"]);
        await web.send("Send items 1, 3", select(pending.session.id, pending.request, "1,3"));
        await bounded(pending.session.nextTurn(), "Web decision", f.signal);
        const executions = f.setup.connector.executions.filter(e => e.connectedAccountId === box.connectedAccountId);
        f.check(box.attempts().map(c => c.input.subject), "two consented attempts", ["Review 1", "Review 3"]);
        f.check(executions.map(e => e.status), "one subsequent failure", [200, 502]);
        const typed = await mailbox(f, b, "Stock"), chat = id(), handle = "+14155550182";
        const sendText = (text: string) => linq(f, chat, handle, text);
        await sendText((await startImessageBinding(b.memberId)).code);
        await sendText("YES");
        const replies = () => f.setup.userCases.messages.filter(m => m.chat === chat);
        for (const selection of ["1,3", "ALL"]) {
          const start = f.models.length, count = replies().length;
          f.script = (_, i) => i === start ? [{ toolName: action, input: mailBatch(typed.account) }] : "Sent.";
          await sendText("Review " + f.key + " " + id());
          await until("signed typed prompt", () => replies().slice(count).some(m => m.text.includes("Review 3")), f.signal);
          await sendText(selection);
          await until("typed settlement", () => replies().slice(count).some(m => m.text.includes("Sent.")), f.signal);
        }
        f.check(typed.attempts().map(e => e.input.subject), "typed subset and all effects",
          ["Review 1", "Review 3", "Review 1", "Review 2", "Review 3"]);
        const stale = await web.park([{ toolName: action, input: mailBatch(box.account) }], "Superseded review");
        await web.send("Instead summarize stock " + f.key);
        await bounded(stale.session.nextTurn(), "withdrawal", f.signal);
        await flush();
        const resolved = events("waka_approval_resolved");
        const accepted = resolved.filter(e => e.properties.decision === "accepted");
        f.check(accepted.map(e => e.properties.channel), "accepted channel sequence", ["web", "imessage", "imessage"]);
        f.check(accepted[0]?.properties.selected_count === 2, "button selected_count independent of delivery");
        f.check(accepted[1]?.properties.selected_count === 2, "typed subset selected_count");
        f.check(accepted[2]?.properties.selected_count === 3, "typed all selected_count");
        f.check(resolved.some(e => e.properties.decision === "withdrawn" && e.properties.selected_count === undefined) &&
          box.attempts().length === 2, "withdrawal has no invented count or effect");
        f.check((await share("public")).ok, "server visibility change");
        const held = f.gate(), controls: number[] = [];
        f.script = async () => { await held.hold(f.signal); return "Stopped"; };
        await browser(web, { token, host: sink.origin, async intercept(req, url, next) {
          const response = await next();
          if (url.pathname === "/eve/v1/web" && req.method() === "DELETE") controls.push(response.status);
          return response;
        } }, async ({ page, switchTeam, pick, send, stop }) => {
          for (const caller of [web, other]) {
            if (caller === other) await switchTeam(other);
            await pick(filename);
            await page.locator("main form li[data-status=ready]").waitFor();
          }
          try {
            await send(f.key + " " + token);
            await bounded(held.entered, "browser turn in progress", f.signal);
            await stop();
            await until("Stop HTTP response", () => controls.length > 0, f.signal);
          } finally { held.release(); }
          await until("settled cancellation", () => events("waka_turn_finished").some(e => e.properties.cancel_reason === "stop_control"), f.signal);
          f.check(controls, "one Stop action", [202]);
          await until("two browser upload events", () => events("waka_upload_started").length >= 2, f.signal, 8000);
        });
        await flush();
        f.check(events("waka_turn_finished").filter(e => e.properties.cancel_reason === "stop_control" &&
          e.properties.org_id === b.orgId && e.properties.outcome === "cancelled").length, "one matching Eve cancellation", 1);
        f.check(JSON.stringify(orgs("waka_upload_started")) === JSON.stringify([a.orgId, b.orgId]), "browser upload switches team");
        f.check(orgs("waka_doc_visibility_changed").length === 1 && orgs("waka_doc_visibility_changed")[0] === a.orgId,
          "server outcome attributed to owner");
        const product = sink.events.filter(e => e.event.startsWith("waka_"));
        f.check(product.length > 0 && product.every(e => [a.orgId, b.orgId].includes(e.properties.org_id) &&
          e.properties.$groups?.team === e.properties.org_id), "event-local team groups");
        const raw = JSON.stringify(sink.requests);
        f.check(![token, title, filename, f.key, "Review 1", "desk1@", "?token="].some(s => raw.includes(s)), "no content or raw links");
        const count = sink.requests.length;
        await browser(web, { reader: docId, host: sink.origin, token }, async ({ page }) => {
          await page.frameLocator("iframe").getByText("Published", { exact: true }).waitFor();
          f.check(await page.context().cookies().then(c => c.length > 0), "public reader with session cookie");
        });
        await flush();
        f.check(sink.requests.length, "isolated reader zero capture", count);
        delete process.env.POSTHOG_KEY;
        try {
          f.check((await share("team")).ok, "server capture disabled still commits");
          await browser(web, {}, async ({ page, pick }) => {
            await pick(filename);
            await page.locator("main form li[data-status=ready]").waitFor();
          });
          await flush();
          f.check(sink.requests.length, "disabled capture no SDK traffic", count);
        } finally { process.env.POSTHOG_KEY = sink.env.POSTHOG_KEY; }
        const original = globalThis.fetch;
        let outages = 0;
        globalThis.fetch = async (input, init) => {
          if (new URL(input instanceof Request ? input.url : input).origin !== sink.origin) return original(input, init);
          outages++;
          return new Response(null, { status: 503 });
        };
        try {
          const saved = await share("public");
          await until("collector outage", () => outages > 0, f.signal);
          f.check(saved.ok && (await f.sql("SELECT visibility FROM doc WHERE id=$1", docId))[0].visibility === "public",
            "SDK outage preserves committed result");
        } finally { globalThis.fetch = original; }
      });
    });
  },
});
