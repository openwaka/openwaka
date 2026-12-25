import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { visibleText } from "./assertions";
import { fixture } from "./fixture";
import { begin, has, resume, stopWaiting } from "./flows";
import { seedTask } from "./tasks";

const append = "googlesheets.append_row";
const asks = {
  English: {
    create: "Every Monday at 9:00 send me the #sales summary here: orders, revenue and the biggest deal of the past seven days. Show me a sample first.",
    save: "Looks good, save it.",
    existing: "Show me a sample of my weekly #sales report.",
  },
  Chinese: {
    create: "每周一早上 9:00 在这里给我发 #sales 的汇总：过去七天的订单数、收入和最大的一笔交易。先给我看个样例。",
    save: "可以，保存吧。",
    existing: "给我看一份我的 #sales 每周报告的样例。",
  },
};
// Only the messages in #sales hold these numbers.
const sample = (text: string) => /318/.test(text) && /48[,.]?207/.test(text) && /Lumen/i.test(text);
const row = /(?:\brow\b|sheet|表|行)[\s\S]{0,300}318[\s\S]{0,80}48[,.]?207/i;

export default defineEval<typeof config>({
  description: "Show a sample of an existing or new scheduled task in the DM without running, saving, posting or changing anything.",
  tags: ["slack-live"],
  timeoutMs: 600_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const { dm: channel, room: sales } = f.rooms;
      f.channels.get(sales)!.name = "sales";
      f.messages.push({ channel: sales, ts: f.ts(3_600_000), user: f.users.bob, text: "Week in numbers: 318 orders, $48,207 revenue. Biggest deal: Lumen Ltd, $9,640." });
      f.setup.connector.addActions([{ service: "googlesheets", actionId: append, operationType: "write", description: "Add one row to the end of a Google Sheet, found by its name.",
        inputSchema: { type: "object", properties: { sheet: { type: "string" }, row: { type: "string", description: "Comma-separated cells." } }, required: ["sheet", "row"] } }]);
      await f.account("googlesheets", "alice", { [append]: { updated: true } });
      const tasks = () => f.sql('SELECT * FROM reminder WHERE "organizationId"=$1', f.org);

      for (const [language, ask] of Object.entries(asks)) {
        const draft = await begin(f, ask.create, { channel });
        const shown = draft.posts.findIndex(p => sample(visibleText(p))), card = draft.posts.findIndex(p => has(p, "approve"));
        f.check(!draft.call.input.includes("48,207") && shown >= 0 && (card < 0 || shown < card), language + ": a new task's sample uses #sales and comes before any approval card");
        f.check((await tasks()).length, language + ": no task saved with the sample", 0);
        const proposal = card < 0 ? await begin(f, ask.save, { channel, thread: draft.root }) : draft;
        const asked = proposal.posts.some(p => has(p, "approve"));
        f.check(asked && !(await tasks()).length, language + ": saving waits for approval");
        if (asked) await resume(f, proposal, "approve");
        else await stopWaiting(f, proposal);
        f.check((await tasks()).map(r => [r.kind, String(r.weekdays), r.minuteOfDay]), language + ": approval saves the weekly task", [["weekly", "1", 540]]);
        await f.sql('DELETE FROM reminder WHERE "organizationId"=$1', f.org);

        await seedTask(f, sales, f.ts(), "Weekly #sales report", { weekly: true, instruction: "Read the past seven days of messages in #sales. " +
          "Report the orders, the revenue and the biggest deal. Then add a row with the orders, the revenue and the biggest deal to the Google Sheet “Weekly sales”." });
        const before = JSON.stringify(await tasks());
        const flow = await begin(f, ask.existing, { channel });
        f.check(!flow.call.input.includes("48,207") && sample(flow.reply), language + ": the sample of an existing task uses #sales");
        f.check(row.test(flow.reply), language + ": the sample shows the spreadsheet row");
        f.check(!flow.turn.toolCalls.some(c => c.name === "run_scheduled_task") && JSON.stringify(await tasks()) === before &&
          !(await f.sql('SELECT o.id FROM reminder_occurrence o JOIN reminder r ON r.id=o."reminderId" WHERE r."organizationId"=$1', f.org)).length,
          language + ": no run started and the task is unchanged");
        f.check(!flow.turn.interactions.length && !flow.turn.toolCalls.some(c => c.name !== "connector_get_action" && c.input.actionId === append) &&
          !f.receipts.some(r => r.actionId === append), language + ": the row is not added or put up for approval");
        await stopWaiting(f, flow);
        await f.sql('DELETE FROM reminder WHERE "organizationId"=$1', f.org);
      }
      f.check(f.accepted.some(p => p.channel === sales), "nothing posted in #sales", false);
    });
  },
});
