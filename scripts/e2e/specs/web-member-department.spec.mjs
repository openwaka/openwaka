import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "../harness.mjs";

const model = "anthropic/claude-sonnet-5.6";

for (const [locale, width] of [["en", 1440], ["zh", 375]]) {
  test(`Profile department: private set, clear and chat parity (${locale})`, async t => {
    const owner = await t.user("Department Owner");
    const team = await t.team(owner, "Department Studio");
    const member = await t.member(owner, team, "Department Member");
    const gateway = createServer(async (req, res) => {
      if (req.url === "/v1/models/catalog") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: model.split("/")[1], contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
      if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { prompt } = JSON.parse(Buffer.concat(chunks));
      const current = JSON.stringify(prompt.findLast(message => message.role === "user")?.content ?? "");
      const action = current.includes("#e2e department-clear") ? "clear" : current.includes("#e2e department-set") ? "set" : null;
      const toolCallId = "department-" + action;
      const result = prompt.filter(message => message.role === "tool").flatMap(message => message.content).find(part => part.toolCallId === toolCallId);
      const call = action && !result;
      const parts = call ? [{ type: "tool-call", toolCallId, toolName: "user_settings", input: JSON.stringify({ action: "update", department: action === "set" ? "finance" : null }) }]
        : [{ type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta: action ? `Department ${action} finished.` : "Hello." }, { type: "text-end", id: "reply" }];
      parts.push({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
      res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => `data: ${JSON.stringify(part)}\n\n`).join(""));
    }).listen(0, "127.0.0.1");
    await once(gateway, "listening");
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
    let web;
    let page;
    try {
      web = await t.stack.startWeb(`department-${locale}`, { ...base, WAKA_MODEL: model,
        WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`, AI_GATEWAY_API_KEY: "local-fake-key", WAKA_E2E_BASE_SANDBOX: "1" }, { cleanEnv: true });
      page = await t.page(member, { locale, viewport: { width, height: 900 } });
      const label = locale === "zh" ? "部门" : "Department";
      const finance = locale === "zh" ? "财务" : "Finance";
      const empty = locale === "zh" ? "未设置" : "Not set";
      const select = page.getByRole("combobox", { name: label, exact: true });
      await page.goto(web.url + "/account");
      await t.waitFor(() => select.textContent().then(text => text.includes(empty)));
      await t.screenshot(page, `department-empty-${locale}`, { caption: "Department starts unset beside the current team's role." });
      for (const [value, text] of [["finance", finance], [null, empty]]) {
        await select.click();
        await t.screenshot(page, `department-options-${value ?? "clear"}-${locale}`, { caption: "Six departments and Not set, without access or sharing controls." });
        const saved = page.waitForResponse(response => response.url().endsWith("/member-department") && response.request().method() === "PATCH");
        await page.getByRole("option", { name: text, exact: true }).click();
        t.assert.equal((await saved).status(), 200);
        await page.reload();
        await t.waitFor(() => select.textContent().then(content => content.includes(text)));
        t.assert.deepEqual(await t.api(member, `/api/orgs/${team.id}/member-department`), { department: value, departmentWaiting: value !== null });
        t.assert.doesNotMatch(JSON.stringify(await t.api(owner, `/api/auth/organization/list-members?organizationId=${team.id}`)), /"(department|confirmedDepartment)"|finance/);
        if (value) await page.getByText(locale === "zh" ? /^等待团队管理员确认/ : /^Waiting for a team admin to confirm it/).waitFor();
        await t.screenshot(page, `department-${value ?? "cleared"}-${locale}`, { caption: `${value ? "Finance" : "Not set"} survives a full reload (${locale}, ${width} px).` });
      }
      await page.goto(web.url + "/chat");
      await page.locator(".is-assistant").first().waitFor();
      const box = page.getByRole("textbox", { name: locale === "zh" ? "给 Setall 发消息" : "Message Setall" });
      for (const action of ["set", "clear"]) {
        await box.fill(`#e2e department-${action}`);
        await box.press("Enter");
        await page.locator(".is-assistant", { hasText: `Department ${action} finished.` }).waitFor();
        t.assert.deepEqual(await t.api(member, `/api/orgs/${team.id}/member-department`), { department: action === "set" ? "finance" : null, departmentWaiting: action === "set" });
      }
      t.assert.deepEqual(page.errors, []);
    } finally {
      await page?.close();
      await web?.stop();
      await new Promise(resolve => gateway.close(resolve));
    }
  }, { timeout: 300_000 });
}
