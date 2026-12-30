import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const webRequire = createRequire(join(root, "apps/web/package.json"));
const eveRoot = dirname(webRequire.resolve("eve/package.json"));
const eveModule = (relPath) => pathToFileURL(join(eveRoot, relPath)).href;

test("Patch 1 (web_fetch): accepts http:// URLs while preserving SSRF guard and rejecting non-HTTP schemes", async () => {
  const { requestPublicUrl } = await import(eveModule("dist/src/public/tools/web-fetch.js"));

  await assert.rejects(
    () => requestPublicUrl("ftp://example.com/file.txt", { headers: {}, maxResponseSize: 1024 }),
    /URL must start with http:\/\/ or https:\/\//,
  );

  // An http:// loopback address must pass URL scheme validation and fail on the public-hostname SSRF guard,
  // not with Eve's upstream "URL must start with https://" rejection.
  await assert.rejects(
    () => requestPublicUrl("http://127.0.0.1/", { headers: {}, maxResponseSize: 1024 }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.doesNotMatch(err.message, /URL must start with https:\/\//);
      return true;
    },
  );
});

test("Patch 2 (web stream): web chat and the routes that run event scripts get maxDuration max", async () => {
  const { createHostRouteTable } = await import(eveModule("dist/src/internal/nitro/host/host-routes.js"));
  const { createEveVercelOptions } = await import(eveModule("dist/src/internal/nitro/host/vercel-build-output-config.js"));

  const routeTable = createHostRouteTable({
    mode: "production",
    vercel: true,
    vercelService: false,
    scheduleRegistrations: [],
    channelRoutes: {
      effective: [
        { method: "POST", urlPath: "/eve/v1/web", name: "web" },
        { method: "POST", urlPath: "/eve/v1/slack", name: "slack" },
        { method: "POST", urlPath: "/eve/v1/events/:sourceId", name: "events" },
        { method: "POST", urlPath: "/eve/v1/telegram", name: "telegram" },
      ],
      preflight: [],
    },
    agentConfig: { name: "waka", channels: [] },
  });

  const extended = ["/eve/v1/web", "/eve/v1/slack", "/eve/v1/events/:sourceId"];
  assert.deepEqual(routeTable.routes.filter((r) => r.vercelFunction === "web-stream").map((r) => r.path), extended);

  const vercelOpts = createEveVercelOptions({
    enabled: true,
    agentName: "waka",
    routeTable,
  });
  for (const path of extended) assert.deepEqual(vercelOpts.functionRules[path], { maxDuration: "max" });
  assert.equal(vercelOpts.functionRules["/eve/v1/telegram"], undefined);
});

test("Eve (compaction): skips prompt measurement on provider-executed web_search and preserves it otherwise", async () => {
  const { handleStepResult } = await import(eveModule("dist/src/execution/step/after-model.js"));

  const runAfterModel = async (toolCalls) => {
    const initialCompaction = { sentinel: "prior-measurement" };
    let currentSession = { compaction: initialCompaction, history: [], outputSchema: undefined };
    const compactionWrites = [];

    const env = {
      ctx: {},
      hostPorts: {
        host: { attachments: { stageToolResultMedia: async (messages) => messages } },
      },
      config: {},
    };
    const harness = {
      session: () => currentSession,
      setSession: (next) => {
        if (next.compaction !== currentSession.compaction) {
          compactionWrites.push(next.compaction);
        }
        currentSession = next;
      },
      position: () => ({ index: 0, line: 0 }),
      view: () => ({ facts: [], tables: { calls: {}, tasks: {}, turns: {}, interactions: {}, responses: {} }, position: { index: 0, line: 0 }, projection: { view: {} } }),
      apply: async () => undefined,
    };

    // Pass a minimal parked approval request so handleStepResult stops cleanly after prompt measurement,
    // without needing full turn-settlement machinery.
    await handleStepResult(env, harness, {
      promptMessages: [{ role: "user", content: "hi" }],
      durableModelPromptMessageCount: 1,
      modelId: "openai/gpt-5.4",
      requestEnvelopeTokens: 100,
      profile: {},
      endsTurnTools: new Map(),
      catalog: {},
      result: {
        text: "",
        finishReason: "tool-calls",
        usage: { inputTokens: 12345 },
        toolCalls,
        toolResults: [],
        content: [],
        response: { messages: [] },
        approvalRequests: [{ callId: "park-1", toolName: "noop", input: {}, prompt: "Approve?" }],
      },
    }).catch(() => undefined);

    return { compactionWrites, finalCompaction: currentSession.compaction, initialCompaction };
  };

  const webSearchRun = await runAfterModel([
    { toolCallId: "ws-1", toolName: "web_search", providerExecuted: true, input: { query: "openwaka" } },
  ]);
  assert.equal(webSearchRun.compactionWrites.length, 0);
  assert.equal(webSearchRun.finalCompaction, webSearchRun.initialCompaction);

  const regularToolRun = await runAfterModel([
    { toolCallId: "rf-1", toolName: "read_file", providerExecuted: false, input: { path: "README.md" } },
  ]);
  assert.equal(regularToolRun.compactionWrites.length, 1);
  assert.notEqual(regularToolRun.finalCompaction, regularToolRun.initialCompaction);
});

test("Eve checkpoint migration upgrades v19 (1.6.1) history and suspended approval state to v21", async () => {
  const { migrateSessionCheckpoint } = await import(eveModule("dist/src/backcompat/checkpoints/checkpoint-migrations.js"));
  const { SESSION_CHECKPOINT_VERSION } = await import(eveModule("dist/src/execution/session/checkpoint.js"));
  const { SESSION_STATE_KEYS } = await import(eveModule("dist/src/kernel/session-state.js"));

  assert.equal(SESSION_CHECKPOINT_VERSION, 21);

  const v19 = {
    version: 19,
    admittedDeliveryKeys: ["del-1"],
    history: [
      { role: "user", content: "Remember marker ALPHA-19" },
      { role: "assistant", content: "Noted ALPHA-19." },
    ],
    serializedContext: {},
    sessionState: {
      snapshot: {
        session: {
          state: {
            [SESSION_STATE_KEYS.turnState]: {
              suspended: [
                {
                  event: "evt-1",
                  messages: [
                    {
                      role: "assistant",
                      content: [{ type: "tool-call", toolCallId: "call-1", toolName: "schedule_task", input: { title: "Check" } }],
                    },
                  ],
                  requests: [
                    {
                      interactionId: "int-1",
                      call: { callId: "call-1", toolName: "schedule_task", input: { title: "Check" } },
                      request: { prompt: "Approve schedule?" },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  };

  const migrated = migrateSessionCheckpoint(v19);
  assert.equal(migrated.kind, "current");
  assert.equal(migrated.checkpoint.version, 21);
  assert.deepEqual(migrated.checkpoint.history, v19.history);
  const migratedTurn = migrated.checkpoint.sessionState.snapshot.session.state[SESSION_STATE_KEYS.turnState];
  assert.equal(migratedTurn.suspended, undefined);
  assert.equal(Array.isArray(migratedTurn.batches), true);
  assert.equal(migratedTurn.batches.length, 1);
  assert.equal(migratedTurn.batches[0].work["call-1"].phase.kind, "awaiting_approval");
  assert.equal(migratedTurn.batches[0].work["call-1"].phase.approval.interactionId, "int-1");
});

// The fake runs this machine's `head`. BSD `head` on macOS reads past its byte count; the sandbox is always Linux.
const linuxOnly = { skip: process.platform === "linux" ? false : "needs GNU head, as in the sandbox" };

// Runs Eve's real Docker CLI wrapper against a fake `docker` that executes `exec` commands on this machine.
async function fakeDocker(t) {
  const { createDockerCli } = await import(eveModule("dist/src/sandbox/runtime/bindings/docker-cli.js"));
  const { createDockerConnection } = await import(eveModule("dist/src/sandbox/runtime/bindings/docker-connection.js"));
  const dir = await mkdtemp(join(tmpdir(), "eve-docker-write-"));
  const docker = join(dir, "docker");
  const log = join(dir, "execs.log");
  const down = join(dir, "down");
  await writeFile(docker, `#!/bin/sh
if [ -e '${down}' ]; then echo "container is not running" >&2; exit 1; fi
echo exec >> '${log}'
while [ "$1" != test-container ]; do shift; done
shift
exec "$@"
`, { mode: 0o755 });
  const previous = process.env.EVE_DOCKER_PATH;
  process.env.EVE_DOCKER_PATH = docker;
  t.after(async () => {
    if (previous === undefined) delete process.env.EVE_DOCKER_PATH;
    else process.env.EVE_DOCKER_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir: join(dir, "workspace"),
    connection: createDockerConnection({ cli: createDockerCli(), containerIdentity: "test-container" }),
    stop: () => writeFile(down, ""),
    execCount: async () => (await readFile(log, "utf8")).trim().split("\n").length,
  };
}

test("Patch 6 (Docker sandbox): writes a skill-sized set of files with one exec and exact contents", linuxOnly, async (t) => {
  const { dir, connection, execCount } = await fakeDocker(t);
  const files = Array.from({ length: 241 }, (_, i) => ({
    path: join(dir, `skills/skill-${i % 16}/references/file-${i}.bin`),
    content: Buffer.alloc((i * 977) % 60_000, i),
  }));
  files.push(
    { path: join(dir, "it's a $HOME `file`.md"), content: "no trailing newline: 你好" },
    { path: join(dir, "empty.txt"), content: "" },
  );
  await connection.writeFiles({ files });

  assert.equal(await execCount(), 1);
  for (const { path, content } of files) assert.deepEqual(await readFile(path), Buffer.from(content), path);
});

test("Patch 6 (Docker sandbox): splits path lists that exceed one argument", linuxOnly, async (t) => {
  const { dir, connection, execCount } = await fakeDocker(t);
  const files = Array.from({ length: 1200 }, (_, i) => ({
    path: join(dir, `${"d".repeat(100)}-${i}`, `${i}.txt`),
    content: `file ${i}`,
  }));
  await connection.writeFiles({ files });

  const execs = await execCount();
  assert.ok(execs > 1 && execs < 10, `${execs} execs`);
  for (const { path, content } of files) assert.equal(await readFile(path, "utf8"), content);
});

test("Patch 10 (Docker sandbox): folders removed together take one exec, and a failure reaches every caller", async (t) => {
  const { dir, connection, stop, execCount } = await fakeDocker(t);
  const folders = Array.from({ length: 16 }, (_, i) => join(dir, `skills/skill ${i}`));
  for (const folder of folders) await mkdir(folder, { recursive: true });
  await writeFile(join(dir, "kept.txt"), "kept");
  const remove = (path) => connection.removePath({ path, recursive: true, force: true });
  await Promise.all(folders.map(remove));
  assert.equal(await execCount(), 1);
  for (const folder of folders) await assert.rejects(stat(folder), { code: "ENOENT" });
  assert.equal(await readFile(join(dir, "kept.txt"), "utf8"), "kept");

  await stop();
  const results = await Promise.allSettled(folders.slice(0, 2).map(remove));
  assert.deepEqual(results.map(({ status }) => status), ["rejected", "rejected"]);
});

test("Patch 6 (Docker sandbox): overwrites in order and keeps file modes", linuxOnly, async (t) => {
  const { dir, connection } = await fakeDocker(t);
  const script = join(dir, "run.sh");
  await mkdir(dir);
  await writeFile(script, "old contents that are longer", { mode: 0o755 });
  await connection.writeFiles({ files: [
    { path: script, content: "new" },
    { path: join(dir, "cleared.txt"), content: "hello" },
    { path: join(dir, "cleared.txt"), content: "" },
  ] });
  assert.equal(await readFile(script, "utf8"), "new");
  assert.equal((await stat(script)).mode & 0o777, 0o755);
  assert.equal(await readFile(join(dir, "cleared.txt"), "utf8"), "");
});

test("Patch 6 (Docker sandbox): a failed write rejects even with unread stdin", async (t) => {
  const { dir, connection, stop } = await fakeDocker(t);
  const large = { path: join(dir, "large.bin"), content: Buffer.alloc(4 * 1024 * 1024) };
  await mkdir(join(dir, "taken"), { recursive: true });
  await assert.rejects(
    () => connection.writeFiles({ files: [{ path: join(dir, "taken"), content: "a directory is in the way" }, large] }),
    /write 2 files into sandbox container/,
  );
  await stop();
  await assert.rejects(() => connection.writeFiles({ files: [large] }), /container is not running/);
});

test("Eve (length truncation): names the truncated tool, asks for smaller steps in every case, and caps retries", async () => {
  const { assertUsableResponse } = await import(eveModule("dist/src/execution/model-port/call/call.js"));
  const { EmptyModelResponseError, toModelCallError } = await import(eveModule("dist/src/execution/model-port/call/errors.js"));
  const { defaultRecoveryHarness } = await import(eveModule("dist/src/execution/model-port/default-policies.js"));
  const { toEntryStream } = await import(eveModule("dist/src/harness/execute-call.js"));

  // 1. toEntryStream reports the tool the model was calling on truncated streams
  const observed = [];
  const truncatedStream = (async function* () {
    yield { type: "tool-input-start", id: "c1", toolName: "write_file" };
    yield { type: "tool-input-delta", id: "c1", delta: "{\"path\":\"app.html\",\"content\":\"<html>..." };
    yield { type: "tool-input-start", id: "c2", toolName: "eve__tool" };
    yield { type: "tool-input-delta", id: "c2", delta: "{\"name\":\"publish_doc\",\"input\":{\"body\":\"..." };
    yield { type: "finish-step", finishReason: "length" };
  })();
  for await (const _part of toEntryStream(truncatedStream, () => undefined, (name) => observed.push(name))) {
    // drain stream
  }
  assert.deepEqual(observed, ["write_file", "eve__tool"]);

  // 2. assertUsableResponse carries truncatedToolNames and a clear length-limit error message
  assert.throws(
    () =>
      assertUsableResponse(
        { finishReason: "length", text: "", toolCalls: [], toolResults: [], content: [], response: { messages: [] } },
        [],
        { allowEmptyStop: true, hasInlineResults: false, truncatedToolNames: ["write_file"] },
      ),
    (err) => {
      assert.ok(err instanceof EmptyModelResponseError);
      assert.equal(err.finishReason, "length");
      assert.deepEqual(err.truncatedToolNames, ["write_file"]);
      assert.match(err.message, /output length limit while streaming write_file/);
      return true;
    },
  );

  // 3. defaultRecoveryHarness empty-response layer: test all 3 length branches + retry caps
  const emptyRecoveryLayer = defaultRecoveryHarness.layers[2];
  const runRecovery = async (errorsToThrow) => {
    const overrides = [];
    let attempt = 0;
    const ctx = {
      purpose: "turn",
      model: {},
      sessionId: "sess-1",
      turnId: "turn-1",
      request: {
        instructions: [],
        messages: [{ role: "user", content: "Build a 3D HTML page" }],
        tools: {},
      },
    };
    let result;
    let thrown;
    try {
      result = await emptyRecoveryLayer.call(ctx, async (override) => {
        overrides.push(override);
        const err = errorsToThrow[attempt++];
        if (err) throw err;
        return { ok: true };
      });
    } catch (err) {
      thrown = err;
    }
    return { overrides, attempts: attempt, result, thrown };
  };

  // Branch A: truncated tool name captured (wrapped via toModelCallError like real runtime)
  const branchA = await runRecovery([
    toModelCallError(new EmptyModelResponseError({ finishReason: "length", truncatedToolNames: ["write_file"] })),
  ]);
  assert.deepEqual(branchA.result, { ok: true });
  assert.equal(branchA.attempts, 2);
  assert.equal(branchA.overrides[1].reasoning, "low");
  const nudgeA = branchA.overrides[1].messages.at(-1).content;
  assert.match(nudgeA, /write_file/);
  assert.match(nudgeA, /output length limit/);
  assert.match(nudgeA, /skeleton|modular/i);

  // Branch B: reasoningTail present without truncated tool name
  const branchB = await runRecovery([
    toModelCallError(new EmptyModelResponseError({ finishReason: "length", reasoningTail: "Plan the Three.js camera..." })),
  ]);
  assert.deepEqual(branchB.result, { ok: true });
  assert.equal(branchB.overrides[1].reasoning, "low");
  const nudgeB = branchB.overrides[1].messages.at(-1).content;
  assert.match(nudgeB, /Plan the Three\.js camera/);
  assert.match(nudgeB, /smaller steps/);

  // Branch C: hidden thinking (no tool name, no reasoningTail) still gets explicit length + chunking nudge
  const branchC = await runRecovery([
    toModelCallError(new EmptyModelResponseError({ finishReason: "length" })),
  ]);
  assert.deepEqual(branchC.result, { ok: true });
  assert.equal(branchC.overrides[1].reasoning, "low");
  const nudgeC = branchC.overrides[1].messages.at(-1).content;
  assert.match(nudgeC, /single-step output length limit/);
  assert.match(nudgeC, /smaller incremental steps/);
  assert.doesNotMatch(nudgeC, /Your previous reply was empty/);

  // Length retry cap: stops after 1 retry (2 total attempts) instead of 4 attempts
  const lengthExhausted = await runRecovery([
    toModelCallError(new EmptyModelResponseError({ finishReason: "length", truncatedToolNames: ["write_file"] })),
    toModelCallError(new EmptyModelResponseError({ finishReason: "length", truncatedToolNames: ["write_file"] })),
    toModelCallError(new EmptyModelResponseError({ finishReason: "length", truncatedToolNames: ["write_file"] })),
  ]);
  assert.equal(lengthExhausted.attempts, 2);
  assert.ok(lengthExhausted.thrown);

  // Non-length empty response preserves up to 3 retries (4 total attempts)
  const nonLength = await runRecovery([
    toModelCallError(new EmptyModelResponseError({ finishReason: "stop" })),
    toModelCallError(new EmptyModelResponseError({ finishReason: "stop" })),
    toModelCallError(new EmptyModelResponseError({ finishReason: "stop" })),
  ]);
  assert.deepEqual(nonLength.result, { ok: true });
  assert.equal(nonLength.attempts, 4);
  assert.equal(nonLength.overrides[1].reasoning, undefined);
  assert.match(nonLength.overrides[1].messages.at(-1).content, /Your previous reply was empty/);
});

async function compactionModules() {
  const { nativeCompactionFor, prepareNativeCompactionRequest } = await import(eveModule("dist/src/execution/model-port/model-profile.js"));
  const { fromAiSdkMessages, toAiSdkMessages } = await import(eveModule("dist/src/execution/model-port/message-codec.js"));
  const profile = (modelId) => ({ gateway: true, nativeCompaction: nativeCompactionFor({ provider: "gateway", modelId }) });
  return {
    profile, fromAiSdkMessages, toAiSdkMessages,
    prepare: (modelId, messages) => prepareNativeCompactionRequest(profile(modelId), { messages }),
    compact: async (modelId, history, reply) => toAiSdkMessages(await profile(modelId).nativeCompaction.compact({
      getHistory: async () => fromAiSdkMessages(history), model: { id: modelId, provider: "gateway" }, requested: true,
      call: async () => ({ finishReason: "stop", messages: fromAiSdkMessages(reply) }),
    }, 0.9)),
  };
}

function signedSummary(text) {
  return {
    role: "assistant",
    content: [{ type: "text", text, providerOptions: { anthropic: { type: "compaction", signature: "signed-" + text } } }],
  };
}

const said = (role, content) => ({ role, content });
const userSaid = (content) => ({ role: "user", kind: "user", content });

test("Eve (Anthropic): context and recalled memory placed ahead of the signed block are sent after it", async () => {
  const { prepare } = await compactionModules();
  const { placeAnchored } = await import(eveModule("dist/src/definitions/messages.js"));
  const summary = signedSummary("summary"), current = userSaid("Next step");
  const memory = { role: "user", kind: "memory.load", content: "Remember this" };
  const context = { role: "user", kind: "context.instruction", content: "Client context" };
  // The turn that recalled the memory was summarized, so Eve places the memory at the start.
  const placed = placeAnchored([summary, current], [{ message: memory, turnId: "summarized" }]);
  assert.deepEqual(placed[0], memory);
  for (const family of ["sonnet", "haiku", "opus"]) {
    const { messages, providerOptions } = prepare(`anthropic/claude-${family}-5.5`, [context, ...placed]);
    assert.deepEqual(messages, [summary, context, memory, current]);
    assert.deepEqual(providerOptions.gateway.only, ["anthropic"]);
  }
});

test("Patch 9 (Anthropic): the signed block stays first when its message holds other text", async () => {
  const { prepare, compact } = await compactionModules();
  const model = "anthropic/claude-sonnet-5.5";
  const summary = signedSummary("latest"), tail = userSaid("Still needed");
  const memory = { role: "user", kind: "memory.load", content: "Remember this" };
  const text = (value) => ({ type: "text", text: value });
  // Text written before the block in a compaction reply is dropped with everything the block replaces.
  const compacted = await compact(model, [signedSummary("old"), userSaid("Summarized"), said("assistant", "Reply"), tail],
    [said("assistant", [text("Earlier"), ...summary.content])]);
  assert.deepEqual(compacted, [summary, tail]);
  // A saved session can hold text after the block in the same message.
  const mixed = said("assistant", [...summary.content, text("Later")]);
  assert.deepEqual(prepare(model, [memory, mixed, tail]).messages, [mixed, memory, tail]);
});

test("Eve (Anthropic): a missing or unsigned compaction reply still fails validation", async () => {
  const { compact } = await compactionModules();
  const reply = said("assistant", "Plain text");
  const model = "anthropic/claude-sonnet-5.5";
  await assert.rejects(compact(model, [reply], [reply]), /without a compaction block/);
  const unsigned = signedSummary("unsigned");
  delete unsigned.content[0].providerOptions.anthropic.signature;
  await assert.rejects(compact(model, [reply], [unsigned]), /unsigned compaction block/);
});

test("Eve (other providers): OpenAI records are sent first and foreign compaction parts are left out", async () => {
  const { prepare, compact } = await compactionModules();
  const prefix = userSaid("Keep");
  const record = said("assistant", [{ type: "custom", kind: "openai.compaction" }]);
  const text = { type: "text", text: "Reply" };
  const messages = [prefix, record, signedSummary("old"), said("assistant", [...signedSummary("summary").content, text])];
  assert.deepEqual(prepare("openai/gpt-5.4", messages), {
    messages: [record, prefix, said("user", "Continue."), said("assistant", [text])],
    providerOptions: { gateway: { only: ["openai"] } },
  });
  assert.deepEqual((await compact("openai/gpt-5.4", [prefix], [record])).at(-1), record);
  assert.deepEqual(prepare("google/gemini-3-pro", messages).messages, [prefix, said("assistant", [text])]);
});

test("Patch 8 (interaction timing): interaction() exposes when a prompt opened and settled", async () => {
  const { emptySessionView, foldEvents, interaction } = await import(eveModule("dist/src/public/events/index.js"));
  const facts = [
    { type: "turn.started", data: { turnId: "t", follows: null, cause: { deliveryId: "d" } } },
    { type: "call.requested", data: { callId: "c", owner: { turnId: "t" }, capability: { kind: "tool", name: "send" } } },
    { type: "interaction.opened", data: { interactionId: "i", subject: { callId: "c" }, request: { kind: "approval", prompt: "Send?" } } },
    { type: "interaction.settled", data: { interactionId: "i", outcome: "accepted" } },
  ];
  const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
  const fold = (count) => foldEvents(emptySessionView(), facts.slice(0, count).map((event, line) => ({
    ...event, meta: { position: { line, index: 0 }, at: at(line), endOfLine: true },
  })));
  const open = interaction(fold(3), "i");
  assert.equal(open.startedAt, at(2));
  assert.equal(open.endedAt, undefined);
  const settled = interaction(fold(4), "i");
  assert.equal(settled.startedAt, at(2));
  assert.equal(settled.endedAt, at(3));
});

test("Patch 11 (evals): only files that can match the requested ids are loaded", async (t) => {
  const { discoverAndImportEvals } = await import(eveModule("dist/src/evals/runner/discover.js"));
  const app = await mkdtemp(join(root, "apps/web/.eve-discover-"));
  t.after(() => rm(app, { recursive: true, force: true }));
  await mkdir(join(app, "evals/wanted"), { recursive: true });
  await mkdir(join(app, "evals/other"));
  await writeFile(join(app, "package.json"), '{"type":"module"}');
  const one = 'import { defineEval } from "eve/evals";\nconst one = defineEval({ async test() {} });\n';
  await writeFile(join(app, "evals/wanted/one.eval.ts"), one + "export default one;\n");
  await writeFile(join(app, "evals/wanted/many.eval.ts"), one + "export default [one, one];\n");
  await writeFile(join(app, "evals/other/broken.eval.ts"), 'throw new Error("loaded");\n');
  const ids = async (...filter) => (await discoverAndImportEvals(app, filter)).map(({ id }) => id);

  assert.deepEqual(await ids("wanted"), ["wanted/many/0000", "wanted/many/0001", "wanted/one"]);
  assert.deepEqual(await ids("wanted/one"), ["wanted/one"]);
  assert.deepEqual(await ids("wanted/many/0001"), ["wanted/many/0001"]);
  assert.deepEqual(await ids("wante"), []);
  await assert.rejects(ids(), /broken\.eval\.ts/, "with no filter, every file is still loaded");
});

test("Eve preserves short card keys by default and can post stable approval IDs for text channels", async () => {
  const { renderInteractions, decodeInputAction } = await import(eveModule("dist/src/channels/chat-sdk/input-actions.js"));
  const interactionId = "review:" + "a".repeat(64);
  const requests = [{ interactionId, request: { kind: "approval", prompt: "Send?", options: [{ id: "approve", label: "Approve" }] } }];
  const prefix = "eve_input:";
  const button = ({ card }) => card.children.find(child => child.type === "actions").children[0];
  const compact = button(renderInteractions(requests, prefix));
  assert.equal(compact.id, prefix + "0.0");
  const full = button(renderInteractions(requests, prefix, {}, undefined, true));
  assert.equal(full.value, "approve");
  assert.deepEqual(decodeInputAction(full.id, prefix, full.value, "message"), { interactionId, optionId: "approve" });
});

test("upgrading a v20 session retains a pending decision and reconnects an active background task", async () => {
  const { migrateSessionCheckpoint } = await import(eveModule("dist/src/backcompat/checkpoints/checkpoint-migrations.js"));
  const { SESSION_STATE_KEYS } = await import(eveModule("dist/src/kernel/session-state.js"));
  const pending = { kind: "awaiting_approval", approval: { interactionId: "review", request: { prompt: "Send?" } } };
  const history = [{ role: "user", content: "Save as a draft." }];
  const state = {
    [SESSION_STATE_KEYS.turnState]: {
      batches: [{ key: { turnId: "turn", sequence: 0, stepIndex: 0 }, work: { ask: { phase: pending } } }],
      remembered: {},
    },
    "eve.work": { tasks: [{
      id: "report", name: "summary", kind: "agent", resumable: true,
      run: { runId: "run", hookToken: "hook", started: true },
      calls: [{ callId: "collect", turnId: "turn" }],
    }] },
  };
  const migrated = migrateSessionCheckpoint({
    version: 20, history, admittedDeliveryKeys: ["initial"], serializedContext: {},
    sessionState: { snapshot: { session: { state } } },
  });
  assert.equal(migrated.kind, "current");
  assert.equal(migrated.checkpoint.version, 21);
  assert.deepEqual(migrated.checkpoint.history, history);
  const turn = migrated.checkpoint.sessionState.snapshot.session.state[SESSION_STATE_KEYS.turnState];
  assert.deepEqual(turn.batches[0].work.ask.phase, pending);
  assert.equal(turn.detached.length, 1);
  assert.equal(turn.detached[0].state.runId, "run");
  assert.equal(turn.detached[0].task.status, "working");
  assert.deepEqual(turn.detached[0].waiting.hookTokens, ["hook"]);
});

test("Eve counts completed delegates when the task ID arrives after the call starts", async () => {
  const { deriveRunFacts } = await import(eveModule("dist/src/evals/runner/derive-run-facts.js"));
  const events = [];
  const event = (type, data) => events.push({ type, data, meta: { position: { line: events.length, index: 0 } } });
  for (const name of ["east", "west"]) {
    const callId = "call-" + name;
    event("call.requested", { callId, capability: { kind: "tool", name: "agent" }, input: {}, owner: { runId: "run" } });
    event("call.started", { callId });
    event("child.opened", { name: "agent", owner: { callId }, sessionId: "child-" + name });
    event("task.started", { kind: "agent", name: "agent", startedBy: { callId }, taskId: "task-" + name });
  }
  for (const name of ["west", "east"]) event("call.settled", { callId: "call-" + name, outcome: "completed", output: name });
  const { subagentCalls } = deriveRunFacts(events);
  assert.deepEqual(subagentCalls.map(({ name, childSessionId, status, output }) => [name, childSessionId, status, output]), [
    ["agent", "child-east", "completed", "east"], ["agent", "child-west", "completed", "west"],
  ]);
});

/** Runs a session on Eve's own kernel, one step at a time. `script` holds the tools each model call asks for. */
async function workflowToolSession(script) {
  const { assembleCoreAgent } = await import(eveModule("dist/src/embed/bare-core-agent.js"));
  const { runCoreStep } = await import(eveModule("dist/src/execution/core/core-step.js"));
  const { workflowToolContinuationDriver } = await import(eveModule("dist/src/execution/tools/workflow/continuation-driver.js"));
  const { defineHarness } = await import(eveModule("dist/src/shared/harness-definition.js"));
  const { MockLanguageModelV4, simulateReadableStream } = await import(pathToFileURL(webRequire.resolve("ai/test")).href);

  const log = [], checkpoints = [];
  let modelCalls = 0;
  const model = new MockLanguageModelV4({ doStream: async () => {
    log.push("model");
    const call = modelCalls++, tools = script[call] ?? [];
    const parts = tools.length
      ? tools.map((toolName, index) => ({ type: "tool-call", toolCallId: `call-${call}-${index}`, toolName, input: "{}" }))
      : [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Done." }, { type: "text-end", id: "t" }];
    return { stream: simulateReadableStream({ chunks: [{ type: "stream-start", warnings: [] }, ...parts, {
      type: "finish", finishReason: { unified: tools.length ? "tool-calls" : "stop", raw: "end" },
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
    }] }) };
  } });
  const inputSchema = { type: "object", properties: {} };
  const agent = assembleCoreAgent({
    name: "waka", model, modelContextWindowTokens: 100_000,
    tools: { browse: { description: "Runs as a workflow", inputSchema }, note: { description: "Runs inline", inputSchema, execute: () => "noted" } },
    harness: defineHarness({ next: (ctx, below) => { log.push(`next:${ctx.reason}`); return below(); } }),
  });
  agent.tools.get("browse").workflowId = "workflow//browse";

  const workflowRuns = { start: async ({ callId, hookToken }) => ({ runId: `run-${callId}`, hookToken }), send: async () => true, interrupt: async () => {}, stop: async () => [] };
  let saved = { session: { sessionId: "session", history: [], compaction: {} } };
  const step = async (input) => {
    const { session, serializedContext, outcome } = await runCoreStep({
      ...agent, ...structuredClone(saved), input, maxSteps: 1, hostPorts: { host: { workflowRuns } }, continuations: [workflowToolContinuationDriver],
      checkpoint: async ({ session, serializedContext }) => { checkpoints.push({ after: log.length, saved: structuredClone({ session, serializedContext }) }); },
    });
    saved = structuredClone({ session, serializedContext });
    return outcome.kind;
  };
  /** Steps until the session waits or the turn ends. */
  const run = async (input) => {
    let outcome = await step(input);
    while (outcome === "continue") outcome = await step();
    return outcome;
  };
  const finish = (callId, result = { status: "completed", output: "Browsed." }) => ({
    continuationWakes: [{ callId, payload: { kind: "outcome", from: { callId, runId: `run-${callId}`, toolName: "browse" }, result } }],
  });
  return { log, checkpoints, step, run, finish, saved: () => saved, restart: (from) => { saved = structuredClone(from); } };
}

test("Patch 12 (workflow tools): `next` runs with reason tasks before the model step that follows them", async () => {
  for (const result of [undefined, { status: "failed", error: "The browser closed." }]) {
    const session = await workflowToolSession([["browse"], ["note"], ["browse"]]);
    assert.equal(await session.run({ message: "Go" }), "waiting");
    assert.deepEqual(session.log, ["next:input", "model"]);
    assert.equal(await session.run(session.finish("call-0-0", result)), "waiting");
    // An inline tool keeps its one call, with reason model.
    assert.deepEqual(session.log.splice(0), ["next:input", "model", "next:tasks", "model", "next:model", "model"]);
    assert.equal(await session.run(session.finish("call-2-0", result)), "settled");
    assert.deepEqual(session.log, ["next:tasks", "model", "next:model"]);
  }
});

test("Patch 12 (workflow tools): tools called together get one `next`, once all of them have finished", async () => {
  const session = await workflowToolSession([["browse", "note", "browse"]]);
  assert.equal(await session.run({ message: "Go" }), "waiting");
  assert.equal(await session.run(session.finish("call-0-2")), "waiting");
  assert.deepEqual(session.log, ["next:input", "model"]);
  assert.equal(await session.run(session.finish("call-0-0")), "settled");
  assert.deepEqual(session.log.slice(2), ["next:tasks", "model", "next:model"]);
});

test("Patch 12 (workflow tools): a restart neither drops nor repeats that `next`", async () => {
  const session = await workflowToolSession([["browse"], ["note"]]);
  await session.run({ message: "Go" });
  // The result is stored, and the process ends before the model step.
  assert.equal(await session.step(session.finish("call-0-0")), "continue");
  assert.deepEqual(session.log, ["next:input", "model"]);
  session.restart(session.saved());
  // The process ends again inside the model step, after its inline tool started.
  const before = session.checkpoints.length;
  await session.step();
  assert.deepEqual(session.log.splice(0), ["next:input", "model", "next:tasks", "model", "next:model"]);
  const started = session.checkpoints[before];
  assert.equal(started.after, 4);
  session.restart(started.saved);
  assert.equal(await session.run(), "settled");
  assert.equal(session.log.includes("next:tasks"), false);
  assert.equal(session.log.at(-1), "next:model");
});
