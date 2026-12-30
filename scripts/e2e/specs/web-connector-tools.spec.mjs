import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("web: account tool permissions persist for admins and remain read-only for members", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const id = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId",
      "connectedAccountId", "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Product team', 'active', $3, 'ca_issues', 'proj-e2e', 'pc_linear', $2, now())`,
    [id, team.id, admin.userId],
  );
  t.connector.addActions([{ actionId: "linear.invite_member", service: "linear", operationType: "write", description: "Invite a person to the workspace.",
    inputSchema: { type: "object", properties: {} } }]);
  const url = "/connector/linear/" + id;
  const page = await t.page(admin, { viewport: { width: 1280, height: 860 } });
  await page.goto(url);
  await page.getByRole("tab", { name: "Tools" }).click();
  const search = page.getByRole("searchbox");
  await search.waitFor();
  const row = (name, screen = page) => screen.getByRole("group", { name, exact: true });
  const selected = (name, mode) => row(name).getByRole("button", { name: mode, pressed: true }).waitFor();
  const click = async button => {
    const saved = page.waitForResponse(r => r.url().endsWith("/tools") && r.request().method() === "PATCH");
    await button.click();
    t.assert.equal((await saved).status(), 200);
    await page.locator('section[aria-busy="false"]').first().waitFor();
  };
  const defaults = async () => {
    await selected("List issues", "Auto");
    await selected("Delete issue", "Auto");
    await selected("Invite member", "Ask");
  };
  await page.getByText("Auto: does what you asked for and asks first when unsure. Tools nobody set still ask before reaching people outside your company", { exact: false }).waitFor();
  await defaults();
  await t.screenshot(page, "defaults", { caption: "Each tool shows what it really does by default: a chat can delete an issue once the person asked for it, and an invitation always shows a card." });
  for (const term of ["delete_issue", "Delete issue", "Delete a Linear issue"]) {
    await search.fill(term);
    await row("List issues").waitFor({ state: "hidden" });
    await row("Delete issue").waitFor();
  }
  await click(row("Delete issue").getByRole("button", { name: "Off" }));
  await page.reload();
  await selected("Delete issue", "Off");
  await page.getByText("Customized").waitFor();
  await t.screenshot(page, "customized", { caption: "Disabling deletion leaves issue lookups available after reload." });
  const self = await t.page(member);
  await self.goto(url + "?tab=tools");
  await self.getByText("Only team admins and the person who added this account can change these permissions.").waitFor();
  t.assert.ok(await row("Delete issue", self).getByRole("button", { name: "Off", pressed: true }).isDisabled());
  t.assert.equal(await self.getByRole("button", { name: "All auto" }).count(), 0);
  await t.screenshot(self, "member", { caption: "A member can inspect team settings without changing them." });
  for (const mode of ["Auto", "Ask", "Off"]) {
    await click(page.getByRole("button", { name: "All " + mode.toLowerCase() }));
    await selected("List issues", mode);
    await selected("Delete issue", mode);
  }
  await click(page.getByRole("button", { name: "Reset to defaults" }));
  await page.reload();
  await defaults();
  t.assert.equal(await page.getByText("Customized").count(), 0);
  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  await mobile.goto(url + "?tab=tools");
  await mobile.getByRole("button", { name: "全部自动" }).waitFor();
  await row("Delete issue", mobile).getByRole("button", { name: "自动", pressed: true }).waitFor();
  await row("Invite member", mobile).getByRole("button", { name: "询问", pressed: true }).waitFor();
  t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth &&
    [...document.querySelectorAll('[role="group"]')].every(el => el.getBoundingClientRect().right <= window.innerWidth)));
  await t.screenshot(mobile, "mobile-zh", { caption: "Chinese tool controls fit a 375-pixel screen." });
  for (const screen of [page, self, mobile]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 150_000 });

test("web: approving a tool permanently runs the pending action once, and the next one runs because the person asked for it", async t => {
  const admin = await t.user("Taylor Bell");
  const team = await t.team(admin, "Store operations");
  const { connectionId } = await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_shop/api-key`, {
    method: "POST", body: { scope: "team", apiKey: "fixture", label: "Main shop" },
  });
  const model = "anthropic/claude-sonnet-5.5";
  const actionId = "e2e_shop.delete_store";
  const decisions = [];
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: model.split("/")[1], contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
    }
    if (req.url.endsWith("/decision-model")) {
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const asked = Object.keys(JSON.parse(Buffer.concat(body).toString()).questions), probability = { asked: 1, permanent: 1, outward: 0 };
      decisions.push(asked);
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        answers: Object.fromEntries(asked.map(key => [key, { type: "boolean", probability: probability[key] }])),
      }));
    }
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = JSON.stringify(prompt.filter(m => m.role === "user"));
    const id = said.includes("#e2e second") ? "second" : said.includes("#e2e first") ? "first" : said.includes("Delete the store.") ? "delete" : null;
    const done = prompt.some(m => m.role === "tool" && m.content.some(p => p.toolCallId === id));
    const call = id && !done;
    res.setHeader("content-type", "text/event-stream");
    const send = part => res.write("data: " + JSON.stringify(part) + "\n\n");
    if (call) send({ type: "tool-call", toolCallId: id, toolName: "integration_execute",
      input: JSON.stringify({ actionId, scope: "team", language: "en", input: {} }) });
    else {
      send({ type: "text-start", id: "answer" });
      send({ type: "text-delta", id: "answer", delta: id === "delete" ? "The store is unchanged." : id ? "Finished " + id + " request." : "Ready to help." });
      send({ type: "text-end", id: "answer" });
    }
    send({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" },
      providerMetadata: { gateway: { cost: "0.000080" } },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.end();
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-approvals", {
      ...env, WAKA_MODEL: model, WAKA_E2E_GATEWAY_ORIGIN: "http://127.0.0.1:" + gateway.address().port,
      AI_GATEWAY_API_KEY: "local-fixture", WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const page = await t.page(admin, { viewport: { width: 1360, height: 880 } });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(web.url + "/chat");
    await page.getByText("Ready to help.").waitFor({ timeout: 60_000 });
    const ask = async id => {
      const input = page.getByRole("textbox", { name: "Message Setall" });
      await input.fill("#e2e " + id + " request");
      await input.press("Enter");
    };
    const executions = () => t.connector.executions.filter(e => e.actionId === actionId && e.userId === team.id);
    const input = page.getByRole("textbox", { name: "Message Setall" });
    await input.fill("Delete the store.");
    await input.press("Enter");
    const reason = page.getByText("This may not be possible to undo.", { exact: true });
    await reason.waitFor({ timeout: 40_000 });
    await page.reload();
    await reason.waitFor();
    t.assert.deepEqual(decisions, [["asked", "permanent", "outward"]]);
    t.assert.equal(executions().length, 0);
    await t.screenshot(page, "reason", { caption: "A permanent deletion waits for approval and keeps its reason after reload." });
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    await page.getByText("The store is unchanged.").waitFor({ timeout: 40_000 });
    t.assert.equal(executions().length, 0);
    await ask("first");
    const always = page.getByRole("button", { name: "Always approve this tool" });
    await always.waitFor({ timeout: 40_000 });
    t.assert.equal(executions().length, 0);
    await t.screenshot(page, "approval", { caption: "The team admin can approve once or allow this tool on the account." });
    await always.click();
    await page.getByText("Finished first request.").waitFor({ timeout: 40_000 });
    t.assert.equal(executions().length, 1);
    const [saved] = await t.query(`SELECT mode FROM service_tool_policy WHERE source = 'connector' AND "targetId" = $1 AND "actionId" = $2`, [connectionId, actionId]);
    t.assert.equal(saved.mode, "auto");
    await page.reload();
    await page.getByText("Always approve enabled").waitFor();
    await t.screenshot(page, "settled", { caption: "The completed card records automatic approval even after reload." });
    await ask("second");
    await page.getByText("Finished second request.").waitFor({ timeout: 40_000 });
    t.assert.equal(executions().length, 2);
    t.assert.equal(await always.count(), 0);
    t.assert.deepEqual(decisions.slice(1), [["asked", "permanent", "outward"], ["asked"]], "a tool set to Auto is checked only for whether the person asked for it");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 200_000 });
