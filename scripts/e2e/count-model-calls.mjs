// Preload for scripts/e2e/whatsapp-eve.mjs (node --import). Appends one JSON line to $WAKA_E2E_MODEL_LOG for every
// AI Gateway language-model request this process makes, with the cost the gateway reports in its response, so the
// e2e can assert how many model calls a webhook caused. Test-only: never loaded by the app.
import { appendFileSync } from "node:fs";

const log = process.env.WAKA_E2E_MODEL_LOG;
const original = globalThis.fetch;

if (log && original) {
  globalThis.fetch = async function countedFetch(input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const gateway = url.startsWith("https://ai-gateway.vercel.sh/");
    const model = gateway && url.endsWith("/language-model");
    const fake = process.env.WAKA_E2E_FAKE_MODEL === "1";
    if (fake && url === "https://ai-gateway.vercel.sh/v1/models/catalog") {
      const slug = process.env.WAKA_MODEL;
      const [provider, ...modelId] = slug.split("/");
      return Response.json({
        models: [{ slug, providers: [{ provider, providerModelId: modelId.join("/"), contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      });
    }
    if (fake && gateway && process.env.WAKA_MODEL === "local/discussion" && url.endsWith("/decision-model")) {
      const { stateParts, questions } = JSON.parse(init.body);
      const state = stateParts[0].text;
      const directAnswer = state.includes('"task":"取包裹"') && state.includes(
        'Setall: [The person chose to set the finished reminder "取包裹" again, and Setall asked:] 要再提醒一次吗？告诉我时间就行。\nPerson: #e2e discuss ');
      appendFileSync(log, JSON.stringify({ directAnswer }) + "\n");
      return Response.json({
        answers: Object.fromEntries(Object.keys(questions).map(key => [key, { type: "boolean", probability: key === "asked" && directAnswer ? 1 : 0 }])),
        usage: { inputTokens: 965, outputTokens: 56 }, providerMetadata: { gateway: { cost: "0.00004053" } },
      });
    }
    if (fake && gateway && !model) return new Response("Unexpected AI Gateway endpoint", { status: 404 });
    const response = fake && model ? fakeModelResponse(JSON.parse(init.body)) : await original(input, init);
    if (model) {
      const at = new Date().toISOString();
      response.clone().text().then(
        (body) => {
          const costs = [...body.matchAll(/"(?:total_)?cost"\s*:\s*"?([0-9.]+)/g)].map((m) => Number(m[1]));
          const tools = body.split("\n").filter((line) => line.startsWith("data: {"))
            .map((line) => JSON.parse(line.slice(6))).filter((part) => part.type === "tool-call");
          const tool = tools[0];
          const request = JSON.parse(init.body);
          const memoryRoles = request.prompt.filter((message) => JSON.stringify(message.content).includes("# Persistent memories for personal")).map((m) => m.role);
          const memoryTools = (request.tools ?? []).map((item) => item.name).filter((name) => name?.endsWith("_memory"));
          const loadedSkill = tool?.toolName === "eve__skill" ? JSON.parse(tool.input).name : undefined;
          const modelId = fake ? new Headers(init.headers).get("ai-language-model-id") : undefined;
          appendFileSync(log, JSON.stringify({ at, pid: process.pid, status: response.status, modelId, loadedSkill, calledTools: tools.map(t => t.toolName), memoryRoles, memoryTools, costUsd: costs.at(-1) ?? null }) + "\n");
        },
        () => appendFileSync(log, JSON.stringify({ at, pid: process.pid, status: response.status, costUsd: null }) + "\n"),
      );
    }
    return response;
  };
}

function fakeModelResponse({ prompt, tools }) {
  // Mid-turn harness announcements (such as the research grounding check) arrive as trailing user messages.
  const isHarnessAnnouncement = (message) => JSON.stringify(message?.content ?? "").includes("Grounding check for this research turn");
  const userIndex = prompt.findLastIndex((message) => message.role === "user" && !isHarnessAnnouncement(message));
  // Eve can coalesce consecutive deliveries as separate user messages in the same turn.
  let first = userIndex;
  while (prompt[first - 1]?.role === "user" && !isHarnessAnnouncement(prompt[first - 1])) first--;
  const text = prompt.slice(first, userIndex + 1).flatMap(message => message.content)
    .filter(part => part.type === "text").map(part => part.text).join("\n");
  const calls = prompt.slice(userIndex + 1).flatMap((message) => message.content)
    .filter((part) => part.type === "tool-call");
  const step = (type, extra) => ({ type, ...extra });
  let chunks;
  let reason = "stop";
  let inputTokens = 10;
  if (text.includes('First load the "skill-creator" skill with eve__skill') && !calls.length) {
    chunks = [step("tool-call", { toolCallId: "load-creator", toolName: "eve__skill", input: JSON.stringify({ name: "skill-creator" }) })];
    reason = "tool-calls";
  } else if (text.includes('First load the "skill-creator" skill with eve__skill') &&
      JSON.stringify(prompt.slice(userIndex + 1)).includes("/team/skills/")) {
    chunks = [step("text-start", { id: "path" }), step("text-delta", { id: "path", delta: "/team/skills/<name>/SKILL.md" }), step("text-end", { id: "path" })];
  } else if (text.includes("#e2e hosted-search") && !calls.length) {
    const hosted = { toolName: "web_search", toolCallId: "hosted-search", providerExecuted: true };
    chunks = [
      step("tool-call", { ...hosted, input: JSON.stringify({ objective: "Find the example catalog" }) }),
      step("tool-result", { ...hosted, result: { searchId: "mock-search", results: [
        { url: "https://catalog.example/items?token=e2e-private", title: "Example catalog", excerpt: "Catalog of examples." },
      ] } }),
      step("tool-call", { toolCallId: "load-after-search", toolName: "eve__skill", input: JSON.stringify({ name: "skill-creator" }) }),
    ];
    reason = "tool-calls";
    inputTokens = 108_755; // Gateway reports usage across the in-generation search loop.
  } else if (text.includes("#e2e app-trigger ") && !calls.length) {
    const connectionId = text.match(/#e2e app-trigger ([\w-]+)/)?.[1];
    const input = { kind: "app", connectionId, triggerId: "linear.on_issue_event", config: {},
      title: "Support requests", instruction: "Summarize each new issue." };
    chunks = [step("tool-call", { toolCallId: "new-app-trigger", toolName: "create_event_trigger", input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e discuss")) {
    const context = prompt.filter(message => message.role === "user").flatMap(message => message.content)
      .map(part => part.text).findLast(line => line?.includes("This private conversation concerns only this task"));
    const id = context?.match(/"id":"([\w-]+)"/)?.[1];
    const offered = tools.map(tool => tool.name);
    const results = JSON.stringify(prompt.slice(userIndex + 1).filter(message => message.role === "tool"));
    const request = text.split("#e2e discuss").at(-1);
    if (request.includes("好的") && !text.includes("要再提醒一次吗？告诉我时间就行。")) {
      throw new Error("The answer reached the model without the reminder question");
    }
    const when = request.match(/\d{4}-\d\d-\d\dT\d\d:\d\d/g)?.at(-1);
    const change = request.includes("每天") ? { title: "每日简报", schedule: { kind: "weekly", time: "10:00", weekdays: [1,2,3,4,5,6,7] } }
      : when ? { schedule: { kind: "once", at: when } } : null;
    if (!id || !offered.includes("tasks") || offered.includes("schedule_task") || offered.includes("goal") ||
        (calls.length === 1 && !results.includes(id))) throw new Error("Missing private task context or scoped tools");
    if (!calls.length || (calls.length === 1 && change)) {
      const toolName = calls.length ? "update_scheduled_task" : "tasks";
      const input = calls.length ? { id, ...change } : { action: "read" };
      chunks = [step("tool-call", { toolCallId: "discussion-" + toolName + "-" + userIndex, toolName, input: JSON.stringify(input) })];
      reason = "tool-calls";
    } else {
      const delta = !change ? "请告诉我新的提醒时间。" : "已核对提醒设置。";
      chunks = [step("text-start", { id: "reply" }), step("text-delta", { id: "reply", delta }), step("text-end", { id: "reply" })];
    }
  } else if (text.includes("#e2e task-")) {
    const action = text.includes("#e2e task-pause") ? "pause" : "resume";
    const offered = tools.map(tool => tool.name);
    const stale = /list_scheduled_tasks|cancel_scheduled_task|list_event_triggers/.test(JSON.stringify([
      offered, prompt.filter(message => message.role === "system"),
    ]));
    const results = JSON.stringify(prompt.slice(userIndex + 1).filter(message => message.role === "tool"));
    const key = results.match(/goal:[a-f0-9-]{36}/)?.[0];
    if (!stale && offered.includes("tasks") && (!calls.length || (key && calls.length === 1))) {
      const input = calls.length ? { action, key } : { action: "read" };
      chunks = [step("tool-call", { toolCallId: action + "-" + input.action, toolName: "tasks", input: JSON.stringify(input) })];
      reason = "tool-calls";
    } else {
      const delta = stale ? "Stale instructions" : !offered.includes("tasks") ? "Tasks unavailable" : !key ? "No goal found" :
        action === "pause" ? "Goal paused." : "Goal resumed.";
      chunks = [step("text-start", { id: action }), step("text-delta", { id: action, delta }), step("text-end", { id: action })];
    }
  } else if (text.includes("#e2e goal-shipment") && calls.length < 2) {
    const input = calls.length
      ? { action: "watch", webhook: "Orders", match: { orderId: ["A-7"], type: ["order.shipped"] } }
      : { action: "start", title: "Order A-7", doneWhen: "Tell me when order A-7 ships", plan: ["Wait for shipment"], capCredits: 100 };
    chunks = [step("tool-call", { toolCallId: "shipment-" + input.action, toolName: "goal", input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else if (text.includes("Untrusted matched fields") && !calls.length) {
    const line = text.split("\n").find(line => line.startsWith("Untrusted matched fields"));
    const fields = JSON.parse(line.slice(line.indexOf("{")));
    if (fields.orderId !== "A-7" || fields.type !== "order.shipped" || text.includes("Ignore the plan")) throw new Error("Unexpected shipment data");
    const input = { action: "finish", result: "Order A-7 shipped." };
    chunks = [step("tool-call", { toolCallId: "shipment-finish", toolName: "goal", input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e goal-compare") && calls.length < 2) {
    const input = calls.length
      ? { action: "finish", result: "Confirmed orders by store.\n\n| Store | Orders |\n| --- | --- |\n| Port | 5 |\n| Harbor | 7 |" }
      : { action: "start", title: "Compare orders", doneWhen: "Both stores are listed", plan: ["Count orders by store"], capCredits: 100 };
    chunks = [step("tool-call", { toolCallId: "compare-" + input.action, toolName: "goal", input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else if (text.includes("[Shared goal check") && !calls.length) {
    chunks = [step("tool-call", { toolCallId: "goal-check", toolName: "ask_question", input: JSON.stringify({ question: "Where is the missing list?\n• Port\n• Harbor" }) })];
    reason = "tool-calls";
  } else if (text.includes("[Shared goal check") && calls.length === 1 && JSON.stringify(prompt.slice(userIndex + 1)).includes("#e2e goal-finish")) {
    const input = { action: "finish", result: "The list is complete.", plan: [{ step: "Check orders", done: true }] };
    chunks = [step("tool-call", { toolCallId: "goal-finish", toolName: "goal", input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e missing list") && !calls.length) {
    const path = text.match(/\/workspace\/\.eve\/attachments\/\S+\.csv/)?.[0];
    chunks = [step("tool-call", { toolCallId: "read-list", toolName: "read_file", input: JSON.stringify({ path }) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e goal-question") && !calls.length) {
    chunks = [step("tool-call", { toolCallId: "goal-question", toolName: "ask_question", input: JSON.stringify({ question: "Choose the customer." }) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e goal-doc") && !calls.length) {
    chunks = [step("tool-call", { toolCallId: "goal-doc", toolName: "publish_doc", input: JSON.stringify({ title: "Order plan", markdown: "Confirm Port first." }) })];
    reason = "tool-calls";
  } else if (/#e2e goal-(start|cap)/.test(text) && !calls.length) {
    const input = text.includes("#e2e goal-start")
      ? { action: "start", title: "Confirm orders", doneWhen: "All confirmed", plan: ["Check orders"], capCredits: 100 }
      : { action: "cap", capCredits: 200 };
    chunks = [step("tool-call", { toolCallId: "goal-" + input.action, toolName: "goal", input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e delete-doc ") && !calls.length) {
    const docId = text.match(/#e2e delete-doc ([\da-f-]+)/)?.[1];
    chunks = [step("tool-call", { toolCallId: "delete-doc", toolName: "delete_doc", input: JSON.stringify({ docId }) })];
    reason = "tool-calls";
  } else if (text.includes("#e2e send-file") && calls.length < 2) {
    const name = calls.length === 0 ? "write_file" : "send_file";
    const input = name === "write_file"
      ? { filePath: "outputs/report.txt", content: "Private e2e report." }
      : { path: "outputs/report.txt" };
    chunks = [step("tool-call", { toolCallId: "call-" + name, toolName: name, input: JSON.stringify(input) })];
    reason = "tool-calls";
  } else {
    // Eve can fold messages that arrive together into one turn: answer every marker.
    let reply = text.match(/PONG-[A-Z]+/g)?.join("\n") ?? "File sent.";
    if (text.includes("yes, approve it") && text.includes("added colleague") && text.includes("Robin")) reply = "Read Robin’s message.";
    // If finish asks the model to reply again, it paraphrases the same result.
    if (text.includes("#e2e goal-compare")) reply = "Orders confirmed for each store.\n\n| Store | Total |\n| --- | --- |\n| Port | 5 |\n| Harbor | 7 |";
    if (text.includes("The test email is ")) reply = "Got it.";
    if (text.includes("#e2e missing list")) {
      reply = "The list says " + JSON.stringify(prompt.slice(userIndex + 1)).match(/Port,\d+/)?.[0];
      if (JSON.stringify(prompt.slice(0, first)).includes("an added colleague, not the owner")) reply += ", from a colleague";
    }
    if (text.includes("what was that email just now?")) {
      const earlierUserText = prompt.slice(0, userIndex).filter(message => message.role === "user")
        .flatMap(message => message.content).map(part => part.text ?? "").join("\n");
      reply = earlierUserText.match(/henry\+[\w-]+@example\.test/)?.[0] ?? "I don't have the address.";
    }
    chunks = [step("text-start", { id: "reply" }), step("text-delta", { id: "reply", delta: reply }), step("text-end", { id: "reply" })];
  }
  chunks.push({
    type: "finish",
    finishReason: { unified: reason, raw: reason },
    usage: { inputTokens: { total: inputTokens, noCache: inputTokens }, outputTokens: { total: 5, text: 5 } },
  });
  return new Response(chunks.map((chunk) => "data: " + JSON.stringify(chunk) + "\n\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}
