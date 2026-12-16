import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

async function dockerConnectionOnLocalShell() {
  const { createDockerConnection } = await import(eveModule("dist/src/sandbox/runtime/bindings/docker-connection.js"));
  const execs = [];
  const connection = createDockerConnection({
    containerIdentity: "test-container",
    cli: {
      async run(args, { stdin } = {}) {
        const command = args.slice(args.indexOf("test-container") + 1);
        execs.push(command);
        const result = spawnSync(command[0], command.slice(1), { input: stdin });
        return {
          exitCode: result.status,
          stdout: result.stdout.toString(),
          stderr: result.stderr.toString(),
          stdoutBytes: result.stdout,
        };
      },
    },
  });
  return { connection, execs };
}

test("Patch 6 (Docker sandbox): writes a skill-sized set of files with one exec and exact contents", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "eve-docker-write-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { connection, execs } = await dockerConnectionOnLocalShell();

  const files = Array.from({ length: 241 }, (_, i) => ({
    path: join(dir, `skills/skill-${i % 16}/references/file-${i}.bin`),
    content: Buffer.alloc((i * 977) % 60_000, i),
  }));
  files.push(
    { path: join(dir, "it's a $HOME `file`.md"), content: "no trailing newline: 你好" },
    { path: join(dir, "empty.txt"), content: "" },
  );
  await connection.writeFiles({ files });

  assert.equal(execs.length, 1);
  for (const { path, content } of files) {
    assert.deepEqual(await readFile(path), Buffer.from(content), path);
  }
});

test("Patch 6 (Docker sandbox): splits long path lists below the argument limit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "eve-docker-write-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { connection, execs } = await dockerConnectionOnLocalShell();

  const files = Array.from({ length: 1200 }, (_, i) => ({
    path: join(dir, `${"d".repeat(100)}-${i}`, `${i}.txt`),
    content: `file ${i}`,
  }));
  await connection.writeFiles({ files });

  assert.ok(execs.length > 1 && execs.length < 10, `${execs.length} execs`);
  for (const command of execs) assert.ok(Buffer.byteLength(command.at(-1)) < 128 * 1024);
  for (const { path, content } of files) assert.equal(await readFile(path, "utf8"), content);
});

test("Patch 6 (Docker sandbox): keeps file modes and reports a failed write", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "eve-docker-write-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { connection } = await dockerConnectionOnLocalShell();

  const script = join(dir, "run.sh");
  await writeFile(script, "old contents that are longer", { mode: 0o755 });
  await connection.writeFiles({ files: [{ path: script, content: "new" }] });
  assert.equal(await readFile(script, "utf8"), "new");
  assert.equal((await stat(script)).mode & 0o777, 0o755);

  await mkdir(join(dir, "taken"));
  await assert.rejects(
    () =>
      connection.writeFiles({
        files: [
          { path: join(dir, "taken"), content: "a directory is in the way" },
          { path: join(dir, "large.bin"), content: Buffer.alloc(1024 * 1024) },
        ],
      }),
    /write 2 files into sandbox container/,
  );
});
