import { createServer } from "node:http";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { startFakeEmail } from "./fake-email.mjs";
import { graphFixture } from "./fake-graph.mjs";
import { startFakeMcp } from "./fake-mcp.mjs";
import { startLocalEvals } from "./slack-evals.mjs";

function paidData(mcp, key) {
  const calls = [], failures = new Set();
  const cost = 10000;
  mcp.routes.set("/data", (req, res, body) => {
    const { id, method, params } = JSON.parse(body);
    if (method !== "tools/call" || req.headers.authorization !== "Bearer " + key) return res.writeHead(401).end();
    const { name, arguments: args } = params;
    calls.push(params);
    const schema = { name: "rates.lookup", arguments_schema: { type: "object", properties: { symbol: { type: "string" } } } };
    let structuredContent;
    if (name === "search") structuredContent = { tools: [schema] };
    else if (name === "batch_get_schema") structuredContent = { tools: { [schema.name]: schema } };
    else if (["batch_use", "batch_quote"].includes(name)) {
      structuredContent = { results: args.calls.map(({ call_id, arguments: input }) => {
        if (failures.has(input.symbol)) return { call_id, successful: false, error: { type: "invalid_arguments" } };
        const price = input.bulk ? 400000 : cost;
        const data = { currency: "USD", estimated_cost_micros_usd: price, max_cost_micros_usd: price,
          estimate_kind: "exact", may_exceed_estimate: false };
        return name === "batch_quote" ? { call_id, successful: true, data }
          : { call_id, successful: true, customer_cost_micros_usd: price, data: { ...input, value: 73 } };
      }) };
    } else return res.writeHead(400).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent } }));
  });
  return { calls, failures, cost };
}

export async function startUserCaseEvals() {
  const mode = process.env.WAKA_USER_CASE_MODE;
  if (!["protocol", "live"].includes(mode)) throw new Error("Select protocol or live user cases");
  const credit = process.env.WAKA_USER_CASE_GROUP === "credit" || process.argv.some(arg => /user-cases\/(U36|U38)$/.test(arg));
  const resources = [];
  /** @template T @param {T} resource @returns {T} */
  const register = resource => { resources.unshift(resource); return resource; };
  async function close() {
    const errors = [];
    for (const resource of resources) {
      try { await resource.close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "User case cleanup failed");
  }
  try {
    const email = register(await startFakeEmail());
    const mcp = register(await startFakeMcp());
    const apiKey = randomUUID(), paid = paidData(mcp, apiKey);
    const phone = { PHONE_NUMBER_ID: "100000000000001", DISPLAY_NUMBER: "15550000000", APP_SECRET: randomUUID(), ACCESS_TOKEN: randomUUID() };
    const graph = graphFixture(phone);
    const whatsapp = register(await graph.startMockGraph());
    const token = "123456:" + randomUUID();
    const telegram = [];
    for (const method of ["getMe", "sendMessage", "sendDocument", "sendMessageDraft", "sendChatAction",
      "editMessageText", "editMessageReplyMarkup", "answerCallbackQuery", "deleteMessage"]) {
      mcp.routes.set("/bot" + token + "/" + method, async (req, res, body) => {
        const type = req.headers["content-type"] ?? "";
        const input = type.startsWith("multipart/") ?
          Object.fromEntries(await new Response(body, { headers: { "content-type": type } }).formData()) : JSON.parse(body || "{}");
        const id = telegram.length + 1;
        telegram.push({ method, input, id });
        const result = method === "getMe" ? { id: 123456, is_bot: true, first_name: "Eval", username: "EvalBot" }
          : ["sendMessage", "sendDocument"].includes(method)
            ? { message_id: id, date: 1780000000, chat: { type: "private", id: Number(input.chat_id) }, text: input.text }
            : true;
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
      });
    }
    const messages = [];
    const linq = createServer(async (req, res) => {
      const path = req.url, chat_id = path.split("/").at(-2);
      if (req.method === "POST" && path.endsWith("/messages")) {
        let body = "";
        for await (const part of req) body += part;
        messages.push({ chat: chat_id, text: JSON.parse(body).message.parts.map(item => item.value).join("") });
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        chat_id, message: { id: randomUUID(), parts: [], created_at: new Date().toISOString() },
      }));
    });
    await new Promise((resolve, reject) => linq.once("error", reject).listen(0, "127.0.0.1", resolve));
    register({ close: () => new Promise(resolve => linq.close(resolve)) });
    const services = {
      LINQ_API_KEY: randomUUID(), LINQ_WEBHOOK_SECRET: "whsec_" + Buffer.from(randomUUID()).toString("base64"),
      LINQ_PHONE_NUMBER: "+14155550100", LINQ_API_BASE_URL: "http://127.0.0.1:" + linq.address().port,
      ...email.env, ...mcp.env, WAKA_SLACK_EVAL_OFFLINE: mode === "protocol" ? "1" : "0",
      WAKA_CREDIT_MARKUP: "1.25", FILE_QUOTA_ORG: String(48 * 1024 ** 2), AISA_API_KEY: apiKey, AISA_MCP_URL: new URL("/data", mcp.url).href,
      TELEGRAM_BOT_TOKEN: token, WAKA_E2E_TELEGRAM_ORIGIN: new URL(mcp.url).origin,
      WHATSAPP_API_URL: whatsapp.url, WHATSAPP_AI_REGION_RESTRICTION: "true",
      WHATSAPP_VERIFY_TOKEN: randomUUID(), WHATSAPP_SCHEDULED_TEMPLATE: "scheduled_result",
      ...Object.fromEntries(Object.entries(phone).map(([key, value]) => ["WHATSAPP_" + key, value])),
    };
    const stack = register(await startLocalEvals(credit ? "billing" : mode, { services }));
    // Chat SDK adapters create independent pools. Drain them before dropping the
    // disposable database so an idle adapter never receives a forced disconnect.
    const pools = new Set();
    const connect = pg.Pool.prototype.connect;
    pg.Pool.prototype.connect = function (...args) {
      if (this !== stack.pool && this.options.connectionString === process.env.DATABASE_URL) pools.add(this);
      return connect.apply(this, args);
    };
    const counters = { external: 0, liveModels: 0, transcriptions: 0 };
    const localFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === "ai-gateway.vercel.sh" && url.pathname.endsWith("/transcription-model")) {
        counters.transcriptions++;
        return Response.json({ text: "Local audio", warnings: [], segments: [] });
      }
      if (mode === "live" && url.hostname === "ai-gateway.vercel.sh" && url.pathname.endsWith("/language-model"))
        counters.liveModels++;
      if (!["localhost", "127.0.0.1", "[::1]", "api.telegram.org", "api.resend.com", "slack.com", "files.slack.com",
        "ai-gateway.vercel.sh"].includes(url.hostname)) {
        counters.external++;
        stack.slack.errors.push("Unexpected external fetch");
        throw new Error("Unexpected external fetch");
      }
      return localFetch(input, init);
    };
    register({ async close() {
      globalThis.fetch = localFetch;
      pg.Pool.prototype.connect = connect;
      await Promise.all([...pools].filter(pool => !pool.ending).map(pool => pool.end()));
    } });
    stack.connector.addActions(["create_draft", "create_calendar_event", "issue_invoice", "delete_message"].map(name => ({
      service: "gmail", actionId: "gmail." + name, description: name.replaceAll("_", " "),
      operationType: name === "delete_message" ? "destructive" : "write", inputSchema: { type: "object", required: [], properties: {} },
    })));
    return { ...stack, close, userCases: { mode, credit, counters, paid, email, mcp, graph, phone, whatsapp, telegram, messages } };
  } catch (error) {
    await close();
    throw error;
  }
}
