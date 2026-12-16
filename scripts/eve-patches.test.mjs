import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const webRequire = createRequire(join(root, "apps/web/package.json"));
const eveRoot = dirname(webRequire.resolve("eve/package.json"));
const eveModule = (relPath) => pathToFileURL(join(eveRoot, relPath)).href;

test("Patch 1 (web_fetch): accepts http:// URLs while preserving SSRF guard and rejecting non-HTTP schemes", async () => {
  const { requestPublicUrl } = await import(eveModule("dist/src/execution/web-fetch/request.js"));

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

test("Patch 2 (web stream): /eve/v1/web gets vercelFunction web-stream with maxDuration max", async () => {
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
      ],
      preflight: [],
    },
    graph: {
      root: {
        agent: {
          config: { name: "waka" },
          connections: [],
          definitions: [],
          schedules: [],
        },
        channels: [],
      },
    },
  });

  const webRoute = routeTable.routes.find((r) => r.method === "POST" && r.path === "/eve/v1/web");
  assert.equal(webRoute?.vercelFunction, "web-stream");

  const vercelOpts = createEveVercelOptions({
    enabled: true,
    agentName: "waka",
    routeTable,
  });
  assert.deepEqual(vercelOpts.functionRules["/eve/v1/web"], { maxDuration: "max" });
});

test("Patch 3 (compaction): skips prompt measurement on provider-executed web_search and preserves it otherwise", async () => {
  const { handleStepResult } = await import(eveModule("dist/src/execution/step/after-model.js"));

  const runAfterModel = async (toolCalls) => {
    const initialCompaction = { sentinel: "prior-measurement" };
    let currentSession = { compaction: initialCompaction, history: [], outputSchema: undefined };
    const compactionWrites = [];

    const env = {
      ctx: {},
      hostPorts: {
        attachments: {
          stageToolResultMedia: async (messages) => messages,
        },
      },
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
      view: () => ({ facts: [], tables: { calls: {}, tasks: {}, turns: {}, interactions: {}, responses: {} }, position: { index: 0, line: 0 } }),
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

test("Eve 1.16.0 checkpoint migration upgrades v19 (1.6.1) history and suspended approval state to v20", async () => {
  const { migrateSessionCheckpoint } = await import(eveModule("dist/src/backcompat/checkpoints/checkpoint-migrations.js"));
  const { SESSION_CHECKPOINT_VERSION } = await import(eveModule("dist/src/execution/session/checkpoint.js"));
  const { SESSION_STATE_KEYS } = await import(eveModule("dist/src/kernel/session-state.js"));

  assert.equal(SESSION_CHECKPOINT_VERSION, 20);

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
  assert.equal(migrated.checkpoint.version, 20);
  assert.deepEqual(migrated.checkpoint.history, v19.history);
  const migratedTurn = migrated.checkpoint.sessionState.snapshot.session.state[SESSION_STATE_KEYS.turnState];
  assert.equal(migratedTurn.suspended, undefined);
  assert.equal(Array.isArray(migratedTurn.batches), true);
  assert.equal(migratedTurn.batches.length, 1);
  assert.equal(migratedTurn.batches[0].work["call-1"].phase.kind, "awaiting_approval");
  assert.equal(migratedTurn.batches[0].work["call-1"].phase.approval.interactionId, "int-1");
});
