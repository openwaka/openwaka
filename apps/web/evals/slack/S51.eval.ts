import { randomUUID } from "node:crypto";
import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { nodes } from "./assertions";
import { fixture } from "./fixture";
import { begin, card, click, has, post, resume, type Flow } from "./flows";
import { dispatchTask, seedTask } from "./tasks";

export default defineEval<typeof config>({
  description: "Post to a joined channel and deliver approved team schedules as new posts, with private review in Slack Connect.",
  tags: ["slack-protocol"],
  timeoutMs: 240_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      f.script = (_, i) => i === 0 ? [{ toolName: "post_to_slack_channel", input: { channel: "#private", text: "Monthly totals" } }] : "Posted.";
      const sent = await begin(f, "Post Monthly totals in #private.");
      const root = sent.posts.find(m => m.channel === f.rooms.private);
      f.check(root?.text === "Monthly totals\n\n_From Alice Chen via Setall_" && !root.thread_ts &&
        !!await f.cache("follow", root.channel, root.ts), "attributed new post starts a followed thread");
      f.check(sent.posts.some(m => m.channel === f.rooms.room && m.thread_ts === sent.root && m.text === "Posted."), "confirmation stays in the original thread");

      const link = `https://team.slack.com/archives/${f.rooms.private}/p${root?.ts.replace(".", "")}`;
      const next = f.models.length;
      const text = `<@${f.users.bob}> Totals confirmed.`;
      f.script = (_, i) => i === next ? [{ toolName: "post_to_slack_channel", input: { threadTs: link, text } }] : "Replied.";
      const reply = await begin(f, "#e2e Reply to " + link + " with " + text, { channel: f.rooms.dm });
      const replies = reply.posts.filter(m => m.channel === f.rooms.private);
      f.check(replies.length === 1 && replies[0].thread_ts === root?.ts &&
        replies[0].text === text + "\n\n_From Alice Chen via Setall_", "DM request preserves the mention in one attributed thread reply");
      f.check(reply.posts.some(m => m.channel === f.rooms.dm && m.text === "Replied."), "thread confirmation returns to the DM");

      const chart = { toolName: "send_slack_chart", input: {
        title: "Orders", type: "bar", categories: ["May", "June"], series: [{ name: "Online", values: [10, 15] }],
      } };
      const startChart = f.models.length;
      const mention = `<@${f.users.bob}> June led.`;
      f.script = (_, i) => i < startChart + 2 ? [chart] : mention;
      const report = await begin(f, `#e2e Chart online orders for May and June and mention <@${f.users.bob}> in the conclusion.`);
      // The background card can arrive on either side of the chart. Exclude at most one deleted card.
      const chartPosts = ({ posts, root }: Flow) => {
        const card = posts.findIndex(m => m.channel === f.rooms.room && m.thread_ts === root &&
          nodes(m.blocks).some(block => block.type === "task_card") && !f.messages.includes(m));
        return card < 0 ? posts : posts.toSpliced(card, 1);
      };
      const delivered = chartPosts(report);
      const charts = report.posts.filter(m => Array.isArray(m.blocks) && m.blocks[0]?.type === "data_visualization");
      f.check(report.turn.toolCalls.filter(c => c.name === chart.toolName && c.status === "completed").length === 2 &&
        charts.length === 1 && charts[0].channel === f.rooms.room && charts[0].thread_ts === report.root &&
        charts[0].text === "Orders\nOnline: May: 10, June: 15",
        "two steps send one chart with fallback text in the current thread");
      f.check(delivered.length === 2 && delivered[0] === charts[0] && delivered[1].thread_ts === report.root &&
        delivered[1].text === mention, "a separate reply mentions the teammate after the chart");

      const finalChart = { ...chart, input: { ...chart.input, takeaway: "**June** led. See https://example.org/orders" } };
      const finalStart = f.models.length;
      f.script = (_, i) => i === finalStart ? [finalChart] : "Unexpected follow-up.";
      const final = await begin(f, "#e2e Chart the orders and give the takeaway in one message.");
      const postsInThread = chartPosts(final).filter(m => m.thread_ts === final.root);
      const blocks = postsInThread[0]?.blocks;
      f.check(postsInThread.length === 1 && Array.isArray(blocks) && blocks[0]?.type === "markdown" &&
        blocks[0]?.text === "**June** led. See [https://example.org/orders](https://example.org/orders)" &&
        blocks[1]?.type === "data_visualization" && postsInThread[0].text === "**June** led. See https://example.org/orders\nOrders\nOnline: May: 10, June: 15",
        "the takeaway and chart end the turn in one message");

      const scheduled = await seedTask(f, f.rooms.room, report.root, "Order chart", {
        instruction: `Chart online orders and mention <@${f.users.bob}> in the conclusion.`,
      });
      const scheduledStart = f.models.length;
      f.script = (_, i) => i === scheduledStart ? [chart] : mention;
      const run = await dispatchTask(f, scheduled);
      const { posts } = await run.observe();
      f.check(posts.length === 2 && posts.every(m => m.channel === f.rooms.room && m.thread_ts === report.root) &&
        Array.isArray(posts[0].blocks) && posts[0].blocks[0]?.type === "data_visualization" &&
        posts[1].text === mention, "a scheduled chart also precedes a separate mention");
      const [receipt] = await f.sql("SELECT status, parts FROM message WHERE id=$1", run.row.segment);
      f.check(receipt?.status === "done" && Array.isArray(receipt.parts) && receipt.parts.some(part =>
        part.type === "tool-post_message" && part.toolCallId === posts[1]?.ts && part.input.text === mention && part.output.ok),
        "the scheduled run records the text reply and its Slack timestamp");

      f.before = async (op, fields) => {
        if (op === "chat.postMessage" && nodes(fields.blocks).some(block => block.type === "data_visualization")) {
          f.before = undefined;
          f.faults.set(op, [{ error: "invalid_blocks" }]);
        }
      };
      const rejected = f.models.length;
      f.script = (_, i) => i === rejected ? [finalChart] : "| Month | Orders |\n|---|---|\n| May | 10 |\n| June | 15 |";
      const fallback = await begin(f, "#e2e Show the orders again.");
      f.check(/invalid_blocks.*Markdown table/.test(f.models[rejected + 1]?.input) &&
        fallback.posts.some(m => m.thread_ts === fallback.root && JSON.stringify(m).includes("June")),
        "Slack rejection reaches the model with table guidance");

      for (const name of ["room", "connect"] as const) {
        const channel = f.rooms[name], title = "Digest for " + name;
        const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16).replace("T", " ");
        const input = { title, instruction: "Report sales", kind: "once", at, slackChannel: name === "room" ? "current" : "#connect" };
        const from = f.models.length;
        f.script = (_, i) => i === from ? [{ toolName: "schedule_task", input }] : "Saved.";
        const flow = await begin(f, "Schedule " + title, { channel: name === "room" ? channel : f.rooms.dm });
        f.check(flow.posts.some(m => has(m, "approve")) && flow.reply.includes("#" + name) &&
          !(await f.reminders()).some(r => r.title === title), "named destination before approval " + name);
        await resume(f, flow, "approve");
        const [task] = await f.sql<{ id: string; chatId: string; key: string; mode: string; visibility: string }>(
          'SELECT r.id,r."chatId",c."channelId" AS key,r."contextMode" AS mode,r.visibility FROM reminder r JOIN chat c ON c.id=r."chatId" WHERE r."organizationId"=$1 AND r.title=$2', f.org, title);
        f.check(task?.key === channel && task.mode === "task" && task.visibility === "org", "channel team task " + name);
        const start = f.accepted.length;
        const first = f.models.length;
        const digest = title + " @" + f.profiles.get(f.users.bob)!.real_name;
        f.script = (_, i) => i === first ? [{ toolName: "bash", input: { command: "echo sales > report.csv" } }]
          : i === first + 1 ? [{ toolName: "send_file", input: { path: "/team/workspace/report.csv" } }] : digest;
        const run = await dispatchTask(f, { ...task, title });
        const result = await run.observe();
        f.check(!["post_to_slack_channel", "create_slack_canvas", "read_slack_canvas", "edit_slack_canvas", "create_slack_list", "read_slack_list", "edit_slack_list", "search_slack"]
          .some(tool => result.call.tools.includes(tool)), "no interactive post tool on schedule " + name);
        if (name === "connect") {
          const review = card(f, post, start);
          const preview = JSON.stringify(f.accepted.slice(start).filter(m => m.channel === f.dm(f.users.alice)));
          f.check(review?.channel === f.dm(f.users.alice) && !result.posts.some(m => m.channel === channel) &&
            JSON.stringify(review.blocks).includes("new post") &&
            preview.includes(digest) && !preview.includes(`<@${f.users.bob}>`), "review a new channel post privately");
          if (review) await click(f, review, post);
        }
        const posts = f.accepted.slice(start).filter(m => m.channel === channel);
        const expected = `${title} <@${f.users.bob}>`;
        f.check(posts.length === 2 && posts.every(m => !m.thread_ts) && posts.some(m => m.text === expected), "one top-level report " + name);
        f.check(posts.some(m => m.files) && result.turn.toolCalls.some(c => c.name === "send_file" && c.status === "completed"),
          "approved attachment delivered at channel level " + name);
      }

      await f.sql("INSERT INTO slack_channel_policy(id,organization_id,slack_team_id,slack_channel_id,default_model) VALUES ($1,$2,$3,$4,'google/gemini-3.8-flash')",
        randomUUID(), f.org, f.team, f.rooms.room);
      const modelOf = async (task: Parameters<typeof dispatchTask>[1], age?: number) => {
        f.script = () => "Suppliers compared.";
        return (await (await dispatchTask(f, task, age)).observe()).call.modelId;
      };
      const task = (level: string) => seedTask(f, f.rooms.room, sent.root, level + " suppliers",
        { instruction: `!${level} Compare the suppliers.` });
      const deep = await task("deep");
      f.check(await modelOf(deep), "a task that names the deep level calls the deep model, not its channel's", "anthropic/claude-opus-5.6");
      f.check(await modelOf(await task("fast")), "a task that names the fast level calls the fast model", "anthropic/claude-haiku-5.5");
      await f.sql('UPDATE organization SET "deepModel"=$1 WHERE id=$2', process.env.WAKA_MODEL, f.org);
      f.check(await modelOf(deep, 0), "the next run calls the model the admin picked since, without a task edit", process.env.WAKA_MODEL);
    });
  },
});
