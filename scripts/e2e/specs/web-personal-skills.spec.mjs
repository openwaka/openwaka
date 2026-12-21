import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const model = "anthropic/claude-sonnet-5.5";
const preference = "Start weekly reports with **decisions**, then list owners and next steps.";
const empty = "Waka keeps what it learns about you here, once it has learned something.";

function localModel() {
  return createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: model.split("/")[1], contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks));
    const current = JSON.stringify(prompt.findLast(message => message.role === "user")?.content ?? "");
    const learn = current.includes("#e2e remember");
    const usage = current.includes("Call usage_balance first");
    const report = current.includes("#e2e weekly");
    const toolName = learn ? "update_personal_skill" : report ? "eve__skill" : "usage_balance";
    const toolCallId = "check-" + toolName;
    const result = prompt.filter(message => message.role === "tool").flatMap(message => message.content)
      .find(part => part.toolCallId === toolCallId);
    const call = (learn || usage || report) && !result;
    const delta = learn ? "I’ll use that format for weekly reports."
      : report ? "I’ve loaded the weekly brief."
      : usage && JSON.stringify(result)?.includes("billingEnabled") ? "This workspace does not use credits."
      : "How can I help you today?";
    const parts = call ? [{ type: "tool-call", toolCallId, toolName, input: JSON.stringify(learn ? { preference } : report ? { name: "weekly-brief" } : {}) }] : [
      { type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta }, { type: "text-end", id: "reply" },
    ];
    parts.push({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" },
      usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""));
  }).listen(0, "127.0.0.1");
}

test("personal skills are private and read-only, and Web admins get a credit shortcut", async t => {
  const admin = await t.user("Alex Morgan");
  const team = await t.team(admin, "Northwind Studio");
  const member = await t.member(admin, team, "Jamie Chen");
  const data = new FormData();
  data.append("file", new File(["---\nname: weekly-brief\ndescription: Prepare a weekly brief.\n---\nSummarize milestones."], "weekly-brief/SKILL.md"));
  const uploaded = await fetch(t.base + "/api/orgs/" + team.id + "/skills/import", {
    method: "POST", headers: { origin: t.base, cookie: admin.cookie }, body: data,
  });
  t.assert.equal(uploaded.status, 200);
  const gateway = localModel();
  await once(gateway, "listening");
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("web-personal-skills", {
      ...base, WAKA_MODEL: model, WAKA_E2E_GATEWAY_ORIGIN: "http://127.0.0.1:" + gateway.address().port,
      AI_GATEWAY_API_KEY: "local-fixture", WAKA_E2E_BASE_SANDBOX: "1",
    }, { cleanEnv: true });
    const page = await t.page(member);
    await page.goto(web.url + "/skills");
    await page.getByText(empty, { exact: true }).waitFor({ timeout: 90_000 });
    t.assert.equal(await page.getByRole("button", { name: "Upload a skill" }).count(), 0);
    await page.locator('img[src*="influencer-outreach"]').first().evaluate(image => image.decode());
    await t.screenshot(page, "01-yours-empty", { fullPage: false, caption: "Yours stays empty until Waka learns a preference." });
    await page.getByRole("link", { name: "Teach Waka in chat" }).click();
    const box = page.getByRole("textbox", { name: "Message Waka" });
    await page.locator(".is-assistant").first().waitFor({ timeout: 90_000 });
    t.assert.match(await box.inputValue(), /remember this preference/);
    await box.fill("/us");
    t.assert.equal((await t.api(member, "/api/orgs/" + team.id + "/skill-commands")).names.includes("usage"), false);
    t.assert.equal(await page.getByRole("option", { name: /\/usage/ }).count(), 0);
    await box.fill("#e2e remember " + preference);
    await box.press("Enter");
    await page.locator(".is-assistant", { hasText: "that format for weekly reports" }).waitFor({ timeout: 60_000 });
    await box.fill("/weekly-brief #e2e weekly");
    await box.press("Enter");
    await page.locator(".is-assistant", { hasText: "loaded the weekly brief" }).waitFor({ timeout: 60_000 });
    await page.goto(web.url + "/skills");
    await page.getByRole("heading", { name: "Recently read" }).waitFor();
    await page.getByRole("link", { name: "weekly-brief", exact: true }).waitFor();
    t.assert.deepEqual((await t.api(member, "/api/orgs/" + team.id + "/skills")).recent, ["weekly-brief"]);
    const about = page.getByRole("link", { name: /About you.*Only you/ });
    await about.waitFor();
    await t.screenshot(page, "02-yours-populated", { fullPage: false, caption: "About you appears above the shared skills with an Only you badge." });
    await about.click();
    const reader = page.getByRole("article");
    await reader.getByRole("heading", { name: "About you" }).waitFor();
    await reader.getByText("Only you", { exact: true }).waitFor();
    await reader.locator("strong", { hasText: "decisions" }).waitFor();
    t.assert.doesNotMatch(await page.locator("main").innerText(), /Edit|Download|\.zip|read \d+|\d+ reads/i);
    await t.screenshot(page, "03-about-you", { fullPage: false, caption: "Private preferences render as Markdown without editing, downloads or counters." });

    const owner = await visitorPage(t, admin);
    await owner.goto(page.url());
    await owner.getByRole("article").getByText(empty).waitFor();
    t.assert.ok(!(await owner.locator("body").innerText()).includes("weekly reports"));
    const other = await t.api(admin, "/api/orgs/" + team.id + "/skills?userId=" + member.userId);
    t.assert.deepEqual(other.personal, { exists: false });
    await owner.goto(web.url + "/skills");
    await owner.getByRole("button", { name: "Upload a skill" }).waitFor();
    await owner.getByText(empty).waitFor();
    await t.screenshot(owner, "04-admin-home", { fullPage: false, caption: "An admin sees their own empty section and can upload a shared skill." });
    await owner.goto(web.url + "/chat");
    await owner.locator(".is-assistant").first().waitFor({ timeout: 60_000 });
    const input = owner.getByRole("textbox", { name: "Message Waka" });
    await input.fill("/");
    const option = owner.getByRole("option", { name: /\/usage.*credit balance/ });
    await option.waitFor();
    await t.screenshot(owner, "05-usage", { fullPage: false, caption: "The admin shortcut checks the team credit balance and recent usage." });
    await option.click();
    t.assert.equal(await input.inputValue(), "/usage ");
    const selected = () => t.posthog.events.filter(event => event.event === "waka_usage_command_selected" && event.properties.org_id === team.id);
    await t.waitFor(() => selected().length === 1, { message: "Admin selected the usage shortcut" });
    t.assert.doesNotMatch(JSON.stringify(selected()), /weekly-brief|decisions|balanceCredits/);
    await input.press("Enter");
    await owner.locator(".is-assistant", { hasText: "This workspace does not use credits." }).waitFor({ timeout: 60_000 });

    await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
    const mobile = await t.page(member, { locale: "zh", viewport: { width: 390, height: 844 } });
    await mobile.goto(page.url());
    await mobile.getByRole("heading", { name: "关于你" }).waitFor();
    await mobile.getByRole("article").getByText("仅自己可见").waitFor();
    t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await t.screenshot(mobile, "06-mobile-zh", { fullPage: false, caption: "The Chinese private reader fits a 390-pixel screen." });
    for (const p of [page, owner, mobile]) t.assert.deepEqual(p.errors, []);
  } finally {
    await web?.stop();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 360_000 });
