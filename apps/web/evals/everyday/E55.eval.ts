import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded, until } from "../slack/observe";
import { contains } from "../user-cases/fixture";
import { everyday } from "./fixture";
import { review } from "./parity";
import { localPage } from "./page-fixture";

export default defineEval<typeof config>({
  description: "Watch a public pricing page after one approval and report a price change that follows a silent run.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const web = await f.web(await f.member());
      const lock = await f.setup.pool.connect();
      const page = await localPage();
      try {
        await bounded(lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))"), "schedule lock", f.signal);
        const { url } = page;
        const pricing = (price: number, minutes = 1, visitors = 1) => "<title>Standard plans</title>"
          + ["Annual billing", "Standard", "$" + price, `Updated ${minutes} minutes ago`, "Visitors: " + visitors].map(line => `<p>${line}</p>`).join("");
        page.body = pricing(30);
        const sources = () => f.sql('SELECT id FROM event_source WHERE "organizationId"=$1', web.actor.orgId);
        const result = await review(web, { toolName: "create_event_trigger", input: {
          kind: "app", triggerId: "web.page_changed", config: { url }, title: "Pricing", instruction: "Report price changes " + f.key,
        } }, "Watch " + url + " and tell me here when a price changes.", {
          shows: ["Standard plans", url, "Check interval · 1 hour", "Report price changes", "private web chat"],
          untouched: async () => !(await sources()).length,
        });
        f.check([result.status, page.reads, (await sources()).length], "one approved starting version", ["completed", 1, 1]);
        f.check(contains(result.output, "Standard\\n$30"), "the setup result shows what was read");
        const tick = async () => {
          await f.sql("UPDATE chat_state_cache SET updated_at=now()-interval '2 hours' WHERE key_prefix='web.page_changed' AND cache_key=$1", result.output.sourceId);
          return bounded(f.t.target.dispatchSchedule("reminders"), "page check", f.signal);
        };
        const start = f.models.length;
        const runs = () => f.sql('SELECT status FROM event_handler_run WHERE "sourceId"=$1', result.output.sourceId);
        for (let i = 0; i < 3; i++) {
          page.body = pricing(30, 5 + i);
          await tick();
        }
        f.check([page.reads, f.models.length - start, (await runs()).length], "three checks without runs or inference while only the relative time moves", [4, 0, 0]);
        page.body = pricing(30, 9, 2);
        f.script = () => [{ toolName: "no_reply", input: { reason: "Only a visitor count changed" } }];
        const silent = await tick();
        await bounded(f.t.target.attach(silent.sessionIds[0]).nextTurn(), "silent change", f.signal);
        await until("silent settlement", async () => (await runs())[0]?.status === "completed", f.signal);
        const afterSilent = f.models.length;
        page.body = pricing(32, 10, 2);
        const reply = "Standard changed from $30 to $32. " + url;
        f.script = () => reply;
        const { sessionIds } = await tick();
        f.check(sessionIds.length, "one session", 1);
        await bounded(f.t.target.attach(sessionIds[0]).nextTurn(), "price report", f.signal);
        const prompt = f.models[afterSilent] ?? "";
        f.check(["Standard", "$30", "$32"].every(text => prompt.includes(text)) && !prompt.includes("Annual billing") && !prompt.includes("Visitors:"), "the changed price with its plan and nothing else");
        await until("price delivery", async () => (await runs()).filter(r => r.status === "completed").length === 2, f.signal);
        await tick();
        f.check((await runs()).length, "one silent run and one price run", 2);
        const reports = (await web.history()).messages.filter(m => contains(m.parts, "Standard changed from $30 to $32"));
        f.check(reports.length, "one delivered report", 1);
        f.check(contains(reports[0]?.parts, url), "report includes the page link");
      } finally {
        page.close();
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); } finally { lock.release(); }
      }
    });
  },
});
