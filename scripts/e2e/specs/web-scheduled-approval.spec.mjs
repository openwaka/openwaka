import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const action = "linear.create_linear_comment";
const instruction = "#e2e comment the weekly numbers";
const comment = "42 orders this week.";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;

/** A fake AI Gateway whose run does its own work first, asks for the comment, and then reports what happened. */
async function startGateway() {
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return res.writeHead(404).end();
    // The runs share the chat's session, so only what follows this run's trigger counts.
    const messages = JSON.parse(Buffer.concat(chunks).toString()).prompt;
    const trigger = messages.findLastIndex((message) => message.role === "user" && JSON.stringify(message).includes(instruction));
    const run = JSON.stringify(messages.slice(trigger));
    const step = trigger < 0 ? { text: "Hi, I'm Waka, your team's AI coworker." }
      : !run.includes("comment-step") ? { tool: "comment-step-" + randomUUID() }
      : { text: /did not allow it|Nobody answered/.test(run) ? "The numbers are ready. The comment was not posted." : "The numbers are posted." };
    const parts = step.text ? [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: step.text }, { type: "text-end", id: "r" }]
      : [{ type: "tool-call", toolCallId: step.tool, toolName: "connector_execute_action", input: JSON.stringify({
        actionId: action, account: "Product team", scope: "personal", language: "en", input: { issueId: "DEMO-1", body: comment },
      }) }];
    parts.push({ type: "finish", finishReason: { unified: step.tool ? "tool-calls" : "stop" }, providerMetadata: { gateway: { cost: "0.0001" } },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(sse).join(""));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("web: a scheduled run asks its creator about a step, goes on after the answer, and remembers Always", async (t) => {
  const owner = await t.user("Maya Silva");
  const team = await t.team(owner, "Harbor Goods");
  const [{ id: memberId }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, owner.userId]);
  t.connector.addActions([{ actionId: action, service: "linear", operationType: "write", description: "Create a comment on an issue.",
    inputSchema: { type: "object", properties: { issueId: { type: "string" }, body: { type: "string" } }, required: ["issueId", "body"], additionalProperties: false } }]);
  const { providerConfigId, connectedAccountId } = t.connector.seedAccount("linear", memberId);
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId", "remoteProjectId", "providerConfigId", "ownerMemberId", "remoteUserId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Product team', 'active', $3, $4, $5, $6, $7, $7, now())`,
    [randomUUID(), team.id, owner.userId, connectedAccountId, t.connector.env.OOMOL_PROJECT_ID, providerConfigId, memberId]);
  const posted = () => t.connector.executions.filter((call) => call.connectedAccountId === connectedAccountId).length;

  const gateway = await startGateway();
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-scheduled-approval", { ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: gateway.origin, WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "" }, { cleanEnv: true });
    const path = `/api/orgs/${team.id}/reminders`;
    const { reminder } = await t.api(owner, path, { method: "POST", body: { title: "Weekly numbers", instruction, schedule: { kind: "interval", everyMinutes: 60 }, platform: "web" } });
    const tick = async () => {
      const response = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
      t.assert.equal(response.status, 200, await response.text());
    };
    const history = async () => (await t.api(owner, "/eve/v1/web")).messages;
    const latestRun = async () => (await t.api(owner, path)).items.find((item) => item.id === reminder.id).runs[0];
    const seen = new Set();
    /** The next new message of Waka in the private chat. */
    const next = async (message) => {
      const added = await t.waitFor(async () => (await history()).find((item) => item.role === "assistant" && !seen.has(item.id) && /Weekly numbers/.test(JSON.stringify(item.parts))),
        { timeout: 90_000, message });
      seen.add(added.id);
      return added;
    };
    const page = await t.page(owner, { viewport: { width: 1280, height: 900 } });
    // Each run needs a slot of its own that the schedule really has. "Run now" twice within a minute reuses the first run.
    let minute = Math.floor(Date.now() / 60_000) - 20;
    const start = async () => {
      await t.query('UPDATE reminder SET "nextRunAt" = $1, "localStart" = $1 WHERE id = $2', [new Date(++minute * 60_000).toISOString(), reminder.id]);
      await tick();
    };
    /** Starts a run and opens its card in web chat. */
    const ask = async () => {
      await start();
      const card = await next("the card");
      t.assert.match(JSON.stringify(card.parts), /has a step that needs your approval/);
      t.assert.equal((await latestRun()).status, "awaiting_continuation");
      await page.goto(web.url + "/chat");
      const shown = page.locator('[data-slot="chat-approval-card"]').filter({ hasText: "Weekly numbers" }).last();
      await shown.getByRole("button", { name: "Only this time", exact: true }).waitFor({ timeout: 60_000 });
      return { card, shown };
    };
    const result = async (expected, outcome) => {
      t.assert.match(JSON.stringify((await next("the result")).parts), expected);
      const run = await t.waitFor(async () => {
        const run = await latestRun();
        return run.taskOutcome && run;
      }, { message: "run outcome" });
      t.assert.equal(run.taskOutcome, outcome, JSON.stringify(run));
    };

    const first = await ask();
    t.assert.equal(posted(), 0, "nothing is posted before the answer");
    for (const text of [comment, "DEMO-1", "Product team", "Linear · "]) await first.shown.getByText(text, { exact: false }).first().waitFor();
    t.assert.deepEqual((await first.shown.getByRole("button").allInnerTexts()).filter((name) => /time|task|allow/.test(name)), ["Only this time", "Always for this task", "Don't allow"]);
    await t.screenshot(page, "step-asked", { caption: "A run reaches a step that needs approval. The card names the automation, the account, the issue and the text, and says how long it waits." });
    await first.shown.getByRole("button", { name: "Only this time", exact: true }).dblclick();
    await result(/The numbers are posted/, "completed");
    t.assert.equal(posted(), 1, "a double click posts once");
    await page.reload();
    await page.getByText("The numbers are posted.").waitFor();
    await t.screenshot(page, "step-once", { caption: "After one approval the same run posts the comment and reports." });

    const declined = await ask();
    await declined.shown.getByRole("button", { name: "Don't allow", exact: true }).click();
    await result(/The comment was not posted/, "partial");
    t.assert.equal(posted(), 1);
    await page.reload();
    await page.getByText("The comment was not posted.", { exact: false }).last().waitFor();
    await t.screenshot(page, "step-declined", { caption: "Declining skips only this step. The run reports the rest and names what was not done." });

    const expired = await ask();
    await t.query("UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = 'scheduled-budget' AND cache_key = $1", [expired.card.id]);
    await tick();
    await result(/The comment was not posted/, "partial");
    t.assert.equal(posted(), 1);
    t.assert.ok(!(await history()).some((item) => item.id === expired.card.id), "an unanswered card goes away");

    const always = await ask();
    await always.shown.getByRole("button", { name: "Always for this task", exact: true }).click();
    await result(/The numbers are posted/, "completed");
    t.assert.equal(posted(), 2);
    await start();
    await result(/The numbers are posted/, "completed");
    t.assert.equal(posted(), 3, "a later run posts without asking");
    await page.goto(web.url + "/reminders/" + reminder.id);
    const steps = page.getByRole("region", { name: "Approved steps" });
    await steps.getByRole("button", { name: /^Revoke/ }).waitFor({ timeout: 60_000 });
    t.assert.match(await steps.innerText(), /DEMO-1/);
    await t.screenshot(page, "step-always", { caption: "Always for this task: the next run posted without asking, and the automation's page lists the step with Revoke." });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 600_000 });
