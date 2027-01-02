import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { db, grantStripeCredits, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { generateText, jsonSchema, stepCountIs, streamText, tool } from "ai";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { CURATED_MODELS, DEFAULT_WORKSPACE_MODEL_ID, isAllowedModelId, modelDisplayName, selectableModels } from "../../lib/model-catalog";
import { hasModelCommand, modelCommandPrefix } from "../../lib/model-command";
import { modelSelection, parseModelCommand, resolveTurnModel, statedContextWindow } from "./model-selection";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

test("selects WAKA_MODEL, or the default model, by ID when no context window is given", () => {
  assert.equal(modelSelection({}), "anthropic/claude-sonnet-5.6");
  assert.equal(modelSelection({ WAKA_MODEL: "  " }), DEFAULT_WORKSPACE_MODEL_ID);
  assert.equal(modelSelection({ WAKA_MODEL: " openai/gpt-5.5 " }), "openai/gpt-5.5");
});

test("states the context window for a model the build catalog does not list", () => {
  assert.deepEqual(modelSelection({ WAKA_MODEL: "acme/new-model", WAKA_MODEL_CONTEXT_TOKENS: " 200000 " }), {
    model: "acme/new-model",
    modelContextWindowTokens: 200_000,
  });
  assert.deepEqual(modelSelection({ WAKA_MODEL_CONTEXT_TOKENS: "1000000" }), {
    model: "anthropic/claude-sonnet-5.6",
    modelContextWindowTokens: 1_000_000,
  });
});

test("keeps the catalog lookup when the context window is unset or malformed", () => {
  for (const value of [undefined, "", "  ", "abc", "200k", "0", "-1", "200000.5", "Infinity", "99999999999999999999"]) {
    assert.equal(modelSelection({ WAKA_MODEL: "acme/new-model", WAKA_MODEL_CONTEXT_TOKENS: value }), "acme/new-model", JSON.stringify(value));
    assert.equal(statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: value }), undefined, JSON.stringify(value));
  }
  assert.equal(statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: " 200000 " }), 200_000);
});

test("calls the configured endpoint with its model ID and key", async (t) => {
  const requests: { url: string; authorization: string | null; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
    return Response.json({
      id: "1", object: "chat.completion", created: 0, model: "acme-large",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hello" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  });
  const selection = modelSelection({
    WAKA_MODEL_BASE_URL: "https://models.example.com/v1", WAKA_MODEL_API_KEY: "key",
    WAKA_MODEL: "acme-large", WAKA_MODEL_CONTEXT_TOKENS: "128000",
  });
  assert.ok(typeof selection === "object" && typeof selection.model === "object");
  assert.equal(selection.modelContextWindowTokens, 128_000);
  const { text } = await generateText({ model: selection.model, prompt: "hi" });
  assert.equal(text, "hello");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://models.example.com/v1/chat/completions");
  assert.equal(requests[0].authorization, "Bearer key");
  assert.equal(requests[0].body.model, "acme-large");
});

test("streams text, runs a tool call and returns its result to an endpoint, without the AI Gateway", async (t) => {
  const bodies: { messages: { role: string; content?: unknown }[] }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const last = body.messages.at(-1);
      const delta = last.role === "tool"
        ? { content: `The answer is ${last.content}.` }
        : { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "add", arguments: '{"a":17,"b":25}' } }] };
      const chunks = [
        { choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: last.role === "tool" ? "stop" : "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${chunks.map((chunk) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "acme-large", ...chunk })}\n\n`).join("")}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const hosts: string[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url: string | URL | Request, init?: RequestInit) => {
    hosts.push(new URL(String(url)).host);
    return realFetch(url, init);
  });
  const { port } = server.address() as AddressInfo;
  const selection = modelSelection({ WAKA_MODEL_BASE_URL: `http://127.0.0.1:${port}/v1`, WAKA_MODEL: "acme-large", WAKA_MODEL_CONTEXT_TOKENS: "128000" });
  assert.ok(typeof selection === "object");
  const add = tool({
    inputSchema: jsonSchema<{ a: number; b: number }>({ type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] }),
    execute: ({ a, b }) => String(a + b),
  });
  const result = streamText({ model: selection.model, prompt: "17 plus 25?", tools: { add }, stopWhen: stepCountIs(3) });
  assert.equal(await result.text, "The answer is 42.");
  assert.equal((await result.steps).length, 2);
  assert.deepEqual(hosts, [`127.0.0.1:${port}`, `127.0.0.1:${port}`]);
  assert.equal(bodies[1].messages.at(-1)?.role, "tool");
});

test("model tokens are case insensitive, standalone and outside examples and quoted material", () => {
  for (const [text, result] of [
    ["!fast", "fast"], ["<@UBOT> (!DEEP)…", "deep"], ["!FaSt，!fast", "fast"], ["foo!fast", null],
    ["!deeper", null], ["!deep_foo", null], ["!fast2", null], ["好!fast", null], ["!fast !DEEP", null],
    ["`!fast` !deep", "deep"], ["``!deep``", null], ["`example\n!fast`", null], ["```md\n!deep\n```\n!fast", "fast"],
    ["  > !deep\n> !fast", null], ["!deep\n> !fast", "deep"], ["```\n!fast", null], ["", null],
  ] as const) assert.equal(parseModelCommand(text), result, text);
  assert.deepEqual(["!fast !deep", "!deep", "`!fast`", "foo!fast"].map(hasModelCommand), [true, true, false, false]);
  assert.deepEqual(modelCommandPrefix("go !d now", 5), { start: 3, end: 5, commands: ["deep"] });
  assert.equal(modelCommandPrefix("!word", 1), null);
  for (const text of ["test!", "> !", "```\n!", "!deeper"]) assert.equal(modelCommandPrefix(text, text.length), null);
});

test("only the curated catalog and the deployment model are selectable", () => {
  const env = { WAKA_MODEL: " vendor/test ", WAKA_MODEL_FAST: "vendor/private" };
  assert.equal(CURATED_MODELS.length, 6);
  assert.equal(selectableModels(env).length, CURATED_MODELS.length + 1);
  assert.equal(isAllowedModelId("vendor/test", env), true);
  assert.equal(modelDisplayName("vendor/test"), "test");
  for (const bad of ["vendor/private", " vendor/test", "default", "bad", null]) assert.equal(isAllowedModelId(bad, env), false);
  assert.deepEqual(selectableModels({ ...env, WAKA_MODEL_BASE_URL: "https://example.test" }), []);
});

function context(current: ReturnType<typeof memberAuth>, text: string, latestMessage = text) {
  const cache = new Map<string, unknown>();
  let reads = 0;
  const turnId = randomUUID();
  const ctx = {
    session: { id: randomUUID(), auth: { current, initiator: current } },
    turn: { id: turnId, status: "running", input: [{ kind: "text", text }] },
    async messages() {
      reads++;
      return [{ role: "user", content: "!deep" }, { role: "user", content: [{ type: "text", text: latestMessage }] }];
    },
    async memo(key: unknown, read: () => Promise<unknown>) {
      assert.deepEqual(key, ["model-selection", turnId]);
      const k = JSON.stringify(key);
      if (!cache.has(k)) cache.set(k, read());
      return cache.get(k);
    },
  } as unknown as Parameters<typeof resolveTurnModel>[0];
  return { ctx, reads: () => reads };
}

test("the same turn resolves once, in command, channel, personal, workspace and deployment order", async t => {
  const f = await slackWorkspace(t);
  const slack = f.makeContext("CROOM").session.auth.current;
  const web = memberAuth("waka-web", f);
  const env = { WAKA_MODEL: " custom/fallback ", WAKA_MODEL_CONTEXT_TOKENS: "150000", WAKA_MODEL_FAST_CONTEXT_TOKENS: "90000" };
  const pick = (auth = web, text = "hello") => resolveTurnModel(context(auth, text).ctx, env);
  assert.equal((await pick()).modelId, "custom/fallback");
  await db.update(tables.organization).set({ defaultModel: "google/gemini-4-neon" }).where(eq(tables.organization.id, f.orgId));
  assert.equal((await pick()).modelId, "google/gemini-4-neon");
  await db.update(tables.member).set({ defaultModel: "openai/gpt-6.3-astra" }).where(eq(tables.member.id, f.memberId));
  for (const app of ["waka-web", "waka-telegram", "waka-whatsapp", "waka-imessage"] as const) {
    const auth = memberAuth(app, f);
    assert.equal((await pick(auth)).modelId, "openai/gpt-6.3-astra");
    assert.equal((await pick(auth, "!deep")).modelId, "anthropic/claude-opus-5.6");
  }
  assert.equal((await pick(slack)).modelId, "openai/gpt-6.3-astra");
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackChannelId: "CROOM",
    slackTeamId: f.makeContext("CROOM").channel.metadata.teamId, defaultModel: "google/gemini-3.8-flash" });
  assert.equal((await pick(slack)).modelId, "google/gemini-3.8-flash");
  const run = context(slack, "!fast");
  const decision = await resolveTurnModel(run.ctx, env);
  assert.equal(decision.commandApplied, true);
  assert.deepEqual(modelSelection(env, decision), { model: "anthropic/claude-haiku-5.5", modelContextWindowTokens: 90000 });
  assert.equal(modelSelection(env, await pick(slack)), "google/gemini-3.8-flash");
  // Scheduled runs keep the prompt cache for an hour. Eve refuses the setting for other models.
  const modelOptions = { promptCache: { anthropic: { ttl: "1h" } } };
  assert.deepEqual(modelSelection(env, decision, true), { model: "anthropic/claude-haiku-5.5", modelContextWindowTokens: 90000, modelOptions });
  assert.deepEqual(modelSelection({}, undefined, true), { model: "anthropic/claude-sonnet-5.6", modelOptions });
  assert.equal(modelSelection(env, await pick(slack), true), "google/gemini-3.8-flash");
  await db.update(tables.organization).set({ fastModel: "default", deepModel: "default" }).where(eq(tables.organization.id, f.orgId));
  assert.deepEqual(await resolveTurnModel(run.ctx, env), decision);
  assert.equal(run.reads(), 1);
  for (const command of ["!fast", "!deep"]) {
    const disabled = await pick(slack, command);
    assert.deepEqual([disabled.modelId, disabled.commandApplied], ["google/gemini-3.8-flash", false]);
  }
});

test("Free teams ignore stored defaults and commands until the first purchase", async t => {
  const f = await slackWorkspace(t);
  const env = { WAKA_BILLING: "1", WAKA_MODEL: "vendor/custom" };
  const events = captureProductEvents(t);
  const web = memberAuth("waka-web", f);
  const slack = f.makeContext("CROOM").session.auth.current;
  const pick = (auth = web, text = "hello") => resolveTurnModel(context(auth, text).ctx, env);
  await db.update(tables.organization).set({ defaultModel: "google/gemini-4-neon" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.member).set({ defaultModel: "openai/gpt-6.3-astra" }).where(eq(tables.member.id, f.memberId));
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackChannelId: "CROOM",
    slackTeamId: f.makeContext("CROOM").channel.metadata.teamId, defaultModel: "google/gemini-3.8-flash" });
  assert.equal((await pick(slack)).modelId, DEFAULT_WORKSPACE_MODEL_ID);
  assert.equal((await pick()).modelId, DEFAULT_WORKSPACE_MODEL_ID);
  for (const command of ["fast", "deep"]) {
    const result = await pick(web, "!" + command);
    assert.deepEqual([result.modelId, result.command, result.commandApplied], [DEFAULT_WORKSPACE_MODEL_ID, command, false]);
    const event = await events.next();
    assert.equal(event.event, "waka_model_command");
    assert.equal(event.properties.stage, "ignored");
  }
  await grantStripeCredits(f.orgId, "in_" + f.orgId, BigInt(100), { source: "top_up" });
  assert.equal((await pick()).modelId, "openai/gpt-6.3-astra");
  assert.equal((await pick(slack)).modelId, "google/gemini-3.8-flash");
  assert.equal((await pick(web, "!deep")).commandApplied, true);
  assert.equal((await events.next()).properties.stage, "applied");
});

test("the composer's choice picks the deep model unless the message, the team or the plan says otherwise", async t => {
  const f = await slackWorkspace(t);
  const smart = memberAuth("waka-web", f, { webModelCommand: "deep" });
  const pick = async (text: string, auth = smart, env = {}) => {
    const { modelId, command, commandApplied } = await resolveTurnModel(context(auth, text).ctx, env);
    return [modelId, command, commandApplied];
  };
  const usual = [DEFAULT_WORKSPACE_MODEL_ID, null, false], deep = ["anthropic/claude-opus-5.6", "deep", true];
  assert.deepEqual(await pick("Compare these offers"), deep);
  assert.deepEqual(await pick("Compare these offers", memberAuth("waka-web", f)), usual);
  // A command that is only quoted is no choice.
  assert.deepEqual(await pick("What does `!fast` do?"), deep);
  assert.deepEqual(await pick("!fast Compare these offers"), ["anthropic/claude-haiku-5.5", "fast", true]);
  assert.deepEqual(await pick("!fast !deep Compare these offers"), usual);
  // Only the web channel signs it, and only the known name counts.
  assert.deepEqual(await pick("Hello", memberAuth("waka-telegram", f, { webModelCommand: "deep" })), usual);
  assert.deepEqual(await pick("Hello", memberAuth("waka-web", f, { webModelCommand: "anthropic/claude-opus-5.6" })), usual);
  // A Free team gets the usual model whatever the request says.
  assert.deepEqual(await pick("Compare these offers", smart, { WAKA_BILLING: "1" }), [DEFAULT_WORKSPACE_MODEL_ID, "deep", false]);
  await db.update(tables.organization).set({ deepModel: "openai/gpt-6.3-astra" }).where(eq(tables.organization.id, f.orgId));
  assert.deepEqual(await pick("Compare these offers"), ["openai/gpt-6.3-astra", "deep", true]);
  await db.update(tables.organization).set({ deepModel: "default" }).where(eq(tables.organization.id, f.orgId));
  assert.deepEqual(await pick("Compare these offers"), [DEFAULT_WORKSPACE_MODEL_ID, "deep", false]);
});

test("scheduled deliveries ignore personal models and commands, and custom endpoints skip all routing", async t => {
  const f = await slackWorkspace(t);
  await db.update(tables.organization).set({ defaultModel: "google/gemini-4-neon" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.member).set({ defaultModel: "openai/gpt-6.3-astra" }).where(eq(tables.member.id, f.memberId));
  const slackTeamId = f.makeContext("C1").channel.metadata.teamId;
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId, slackChannelId: "G1", defaultModel: "google/gemini-3.8-flash" });
  for (const threadId of ["G1", "C1:123.456"]) {
    const run = context(memberAuth("waka-slack", f, { scheduledOccurrenceId: "run", threadId, slackTeamId }), "!deep");
    const selected = await resolveTurnModel(run.ctx, {});
    assert.equal(selected.modelId, threadId === "G1" ? "google/gemini-3.8-flash" : "google/gemini-4-neon");
    assert.equal(run.reads(), 0);
  }
  const run = context(memberAuth("waka-web", f), "!fast");
  const selected = await resolveTurnModel(run.ctx, { WAKA_MODEL: "one", WAKA_MODEL_BASE_URL: "https://example.test", WAKA_MODEL_CONTEXT_TOKENS: "10000" });
  assert.deepEqual([selected.modelId, selected.commandApplied, run.reads()], ["one", false, 0]);
});

test("a member's task runs on the level its saved instruction names, over the model of its channel", async t => {
  const f = await slackWorkspace(t);
  const events = captureProductEvents(t);
  const channelModel = "google/gemini-3.8-flash", hour = { promptCache: { anthropic: { ttl: "1h" } } };
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackChannelId: "CROOM",
    slackTeamId: f.makeContext("CROOM").channel.metadata.teamId, defaultModel: channelModel,
    allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto" });
  const set = (values: Partial<typeof tables.organization.$inferInsert>) =>
    db.update(tables.organization).set(values).where(eq(tables.organization.id, f.orgId));
  const due = async (instruction: string, unowned = false) =>
    (await scheduledToolsContext(f, "CROOM:123.456", "org", unowned, instruction)).ctx.session.auth.current;
  // The trigger carries the instruction, and quoted material can carry a command. Neither is read as one.
  const call = async (auth: ReturnType<typeof memberAuth>, env = {}) => {
    const run = context(auth, "Instruction: !fast");
    const decision = await resolveTurnModel(run.ctx, env);
    assert.equal(run.reads(), 0);
    return modelSelection(env, decision, true);
  };
  const deep = await due("!deep Compare the suppliers."), fast = await due("Compare the suppliers. !FAST");
  for (const run of [fast, deep]) {
    assert.deepEqual(await call(run, { WAKA_BILLING: "1" }), { model: DEFAULT_WORKSPACE_MODEL_ID, modelOptions: hour });
  }
  assert.deepEqual(await call(deep), { model: "anthropic/claude-opus-5.6", modelOptions: hour });
  assert.deepEqual(await call(fast), { model: "anthropic/claude-haiku-5.5", modelOptions: hour });
  assert.equal(await call(await due("Compare the suppliers. Never use `!deep`.")), channelModel);
  // An outside participant's task has no member.
  assert.equal(await call(await due("!deep Compare the suppliers.", true)), channelModel);
  // The task saves the level, not a model.
  await set({ deepModel: "openai/gpt-6.3-astra" });
  assert.equal(await call(deep), "openai/gpt-6.3-astra");
  await set({ deepModel: "default" });
  assert.equal(await call(deep), channelModel);
  assert.ok(typeof await call(deep, { WAKA_MODEL: "one", WAKA_MODEL_BASE_URL: "https://example.test", WAKA_MODEL_CONTEXT_TOKENS: "10000" }) === "object");
  // A member's task may post where nobody can type !deep.
  await set({ deepModel: null });
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  f.room.members.push("USENDER");
  f.room.external = true;
  assert.deepEqual(await call(await due("!deep Compare the suppliers.")), { model: "anthropic/claude-opus-5.6", modelOptions: hour });
  await events.none();
});

test("Slack outsider, guest and unverified messages cannot select deep or inherit a personal model", async t => {
  const f = await slackWorkspace(t);
  const auth = f.makeContext("CROOM").session.auth.current;
  const outsider = memberAuth("waka-slack", { orgId: f.orgId, userId: null, memberId: null }, {
    slackExternalSender: "true", slackUserId: "UVISITOR", slackTeamId: f.makeContext("CROOM").channel.metadata.teamId, slackThreadId: "CROOM:123.456",
  });
  await db.update(tables.member).set({ defaultModel: "openai/gpt-6.3-astra" }).where(eq(tables.member.id, f.memberId));
  for (const flag of ["external", "guest", "unavailable"] as const) {
    f.room[flag] = true;
    for (const caller of [auth, outsider]) {
      const deep = await resolveTurnModel(context(caller, "!deep").ctx, {});
      assert.deepEqual([deep.modelId, deep.commandApplied], ["anthropic/claude-sonnet-5.6", false]);
      assert.equal((await resolveTurnModel(context(caller, "!fast").ctx, {})).commandApplied, true);
    }
    f.room[flag] = false;
  }
});

test("Slack uses only a signed trigger and records a command once without message content or model IDs", async t => {
  const f = await slackWorkspace(t);
  const auth = f.makeContext("CROOM").session.auth.current;
  const wrapped = "<slack_message>!deep private history</slack_message>";
  const events = captureProductEvents(t);
  const ordinary = await resolveTurnModel(context(auth, wrapped).ctx, {});
  assert.equal(ordinary.command, null);
  const signed = memberAuth("waka-slack", f, {
    ...auth.attributes, slackMessageTs: "123.456", slackModelCommand: "fast",
  });
  const run = context(signed, wrapped);
  for (let i = 0; i < 2; i++) assert.equal((await resolveTurnModel(run.ctx, {})).command, "fast");
  assert.equal(run.reads(), 0);
  const event = await events.next();
  assert.equal(event.event, "waka_model_command");
  assert.deepEqual(ownProperties(event), { product: "waka", org_id: f.orgId, source: "agent", command: "fast", stage: "applied" });
  await events.none();
});

test("Teams selects from the opening request and applies the admitted room's model policy", async t => {
  const f = await slackWorkspace(t);
  await db.update(tables.organization).set({ defaultModel: "google/gemini-4-neon" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.member).set({ defaultModel: "openai/gpt-6.3-astra" }).where(eq(tables.member.id, f.memberId));
  const room = { teamsConnectionId: "install", teamsTenantId: "tenant", teamsConversationType: "channel" };
  const internal = memberAuth("waka-teams", f, room);
  const external = memberAuth("waka-teams", f, { ...room, teamsExternalFingerprint: "verified-external-audience" });
  const scheduled = memberAuth("waka-teams", f, { ...room, scheduledOccurrenceId: "run", scheduledSegmentId: "segment" });
  const pick = async (auth: typeof internal, request: string) => {
    const run = context(auth, request, "<teams_channel_context>Earlier !deep request</teams_channel_context>");
    const result = await resolveTurnModel(run.ctx, {});
    assert.equal(run.reads(), 0);
    return [result.modelId, result.command, result.commandApplied];
  };
  assert.deepEqual(await pick(internal, "Hello"), ["openai/gpt-6.3-astra", null, false]);
  assert.deepEqual(await pick(internal, "!deep"), ["anthropic/claude-opus-5.6", "deep", true]);
  assert.deepEqual(await pick(external, "Hello"), ["google/gemini-4-neon", null, false]);
  assert.deepEqual(await pick(external, "!deep"), ["google/gemini-4-neon", "deep", false]);
  assert.deepEqual(await pick(external, "!fast"), ["anthropic/claude-haiku-5.5", "fast", true]);
  assert.deepEqual(await pick(scheduled, "!fast"), ["google/gemini-4-neon", null, false]);
});

test("retired 5.5 selections upgrade to 5.6 without downgrading Opus to Sonnet and preserve display names", async t => {
  assert.equal(modelDisplayName("anthropic/claude-sonnet-5.5"), "Claude Sonnet 5.5");
  assert.equal(modelDisplayName("anthropic/claude-opus-5.5"), "Claude Opus 5.5");
  const f = await slackWorkspace(t);
  const web = memberAuth("waka-web", f);
  const slack = f.makeContext("CROOM").session.auth.current;
  await db.update(tables.organization).set({ defaultModel: "anthropic/claude-opus-5.5" }).where(eq(tables.organization.id, f.orgId));
  assert.equal((await resolveTurnModel(context(web, "hello").ctx, {})).modelId, "anthropic/claude-opus-5.6");
  await db.update(tables.organization).set({ defaultModel: null }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.member).set({ defaultModel: "anthropic/claude-opus-5.5" }).where(eq(tables.member.id, f.memberId));
  assert.equal((await resolveTurnModel(context(web, "hello").ctx, {})).modelId, "anthropic/claude-opus-5.6");
  await db.update(tables.member).set({ defaultModel: null }).where(eq(tables.member.id, f.memberId));
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackChannelId: "CROOM",
    slackTeamId: f.makeContext("CROOM").channel.metadata.teamId, defaultModel: "anthropic/claude-opus-5.5",
  });
  assert.equal((await resolveTurnModel(context(slack, "hello").ctx, {})).modelId, "anthropic/claude-opus-5.6");
});
