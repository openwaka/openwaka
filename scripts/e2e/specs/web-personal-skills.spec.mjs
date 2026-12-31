import { copyFile, mkdir } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const model = "anthropic/claude-sonnet-5.6";
const preference = "Start weekly reports with **decisions**, then list owners and next steps.";
const directory = "/tmp/pr217-v2-screenshots";

// The page renders the notes as Markdown.
const shownPreference = preference.replaceAll("**", "");
const memory = "Use bullet points for my weekly reports.";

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
    const save = current.includes("#e2e save memory");
    const forget = current.includes("#e2e forget memory");
    const toolName = save ? "personal__save_memory" : forget ? "personal__remove_memory" : learn ? "user_settings" : report ? "eve__skill" : "usage_balance";
    const toolCallId = "check-" + toolName;
    const result = prompt.filter(message => message.role === "tool").flatMap(message => message.content)
      .find(part => part.toolCallId === toolCallId);
    const call = (learn || usage || report || save || forget) && !result;
    const delta = save ? "Saved format." : forget ? "Removed format." : learn ? "I’ll use that format for weekly reports."
      : report ? "I’ve loaded the weekly brief."
      : usage && JSON.stringify(result)?.includes("billingEnabled") ? "This workspace does not use credits."
      : "How can I help you today?";
    const parts = call ? [{ type: "tool-call", toolCallId, toolName, input: JSON.stringify(save ? { text: memory } : forget ? { index: 0 } : learn ? { action: "remember_context", preference } : report ? { name: "weekly-brief" } : {}) }] : [
      { type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta }, { type: "text-end", id: "reply" },
    ];
    parts.push({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" },
      usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""));
  }).listen(0, "127.0.0.1");
}

test("Profile edits private context and only admins see skill usage and the credit shortcut", async t => {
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
    await mkdir(directory, { recursive: true });
    const capture = async (target, name, caption) =>
      copyFile(await t.screenshot(target, name, { fullPage: false, caption }), directory + "/" + name + ".png");
    const checkSkills = async target => {
      await target.getByRole("tree", { name: "Team skills" }).getByRole("treeitem", { name: "Weekly brief" }).waitFor({ timeout: 90_000 });
      await target.getByRole("tree", { name: "Provided by Setall" }).waitFor();
      t.assert.doesNotMatch(await target.locator("body").innerText(), /\bYours\b|About you|Personal context/);
    };
    await checkSkills(page);
    t.assert.equal(await page.getByRole("button", { name: "Upload a skill" }).count(), 0);
    await page.goto(web.url + "/chat");
    const box = page.getByRole("textbox", { name: "Message Setall" });
    await page.locator(".is-assistant").first().waitFor({ timeout: 90_000 });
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
    await checkSkills(page);
    t.assert.equal(await page.getByRole("heading", { name: "Skill usage" }).count(), 0);
    const skills = await t.api(member, "/api/orgs/" + team.id + "/skills");
    t.assert.deepEqual(skills.recent, []);
    t.assert.equal("personal" in skills, false);

    await page.goto(web.url + "/account");
    await page.getByRole("tab", { name: "Personal context" }).click();
    t.assert.equal(new URL(page.url()).searchParams.get("tab"), "context");
    const editor = page.getByRole("textbox", { name: "Personal context" });
    const notes = page.getByRole("region", { name: "Personal context" });
    const edit = notes.getByRole("button", { name: "Edit", exact: true });
    await notes.getByRole("listitem").locator("strong", { hasText: "decisions" }).waitFor();
    t.assert.doesNotMatch(await notes.innerText(), /\*\*/);
    t.assert.equal(await editor.count(), 0);
    await edit.click();
    t.assert.equal(await editor.inputValue(), "- " + preference);
    await page.getByText(/your requests.*shared team channels.*without revealing private details.*admins can’t see your notes/).waitFor();
    // The limit is in bytes, so Chinese text reaches it at about a third of the characters.
    await editor.fill("字".repeat(5462));
    await page.getByText("16.1 / 16 KB").waitFor();
    t.assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
    await editor.fill("Discard this change.");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await edit.click();
    t.assert.equal(await editor.inputValue(), "- " + preference);
    const edited = "I lead product reviews for our design team.\n\n- " + preference + "\n- Use plain English and short paragraphs.";
    await editor.fill(edited);
    await capture(page, "profile-context-edit", "Editing shows the Markdown source with the count, Cancel and Save.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Personal context saved", { exact: true }).waitFor();
    await page.reload();
    await notes.getByRole("listitem").nth(1).waitFor();
    t.assert.equal(await notes.getByRole("listitem").count(), 2);
    t.assert.doesNotMatch(await notes.innerText(), /\*\*/);
    await capture(page, "profile-personal-context", "Personal context in Profile persists after a reload and explains how Setall adapts replies in team channels.");

    const owner = await visitorPage(t, admin);
    await owner.goto(page.url());
    await owner.getByRole("button", { name: "Add context" }).waitFor();
    await capture(owner, "profile-context-empty", "Before any notes, the page suggests what to write.");
    await owner.getByRole("button", { name: "Add context" }).click();
    t.assert.equal(await owner.getByRole("textbox", { name: "Personal context" }).inputValue(), "");
    const other = await t.api(admin, "/api/orgs/" + team.id + "/personal-context?userId=" + member.userId);
    t.assert.equal(other.instructions, "");
    await owner.goto(web.url + "/skills");
    await checkSkills(owner);
    await owner.getByRole("button", { name: "Upload a skill" }).waitFor();
    await owner.getByRole("region", { name: "Skill usage" }).getByRole("link", { name: /Weekly brief.*1/ }).waitFor();
    await owner.locator('img[src*="influencer-outreach"]').first().evaluate(image => image.decode());
    await capture(owner, "skills-clean", "Admins can see team skill usage alongside the playbooks.");
    await owner.goto(web.url + "/chat");
    await owner.locator(".is-assistant").first().waitFor({ timeout: 60_000 });
    const input = owner.getByRole("textbox", { name: "Message Setall" });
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

    // The commands load with the history, not after it, so a sent command is highlighted as soon as it shows.
    let showHistory;
    const held = new Promise((resolve) => { showHistory = resolve; });
    await owner.route("**/eve/v1/web", async (route) => {
      if (route.request().method() === "GET") await held;
      await route.continue();
    });
    // Listen only after the old page is gone: typing "/" above asked for the commands too, and that answer can be late.
    await owner.reload({ waitUntil: "commit" });
    const commands = await owner.waitForResponse((response) => response.url().endsWith("/skill-commands"), { timeout: 30_000 });
    await commands.finished();
    t.assert.equal(await owner.getByText("/usage", { exact: true }).count(), 0, "the history is still loading");
    await owner.evaluate(() => {
      new MutationObserver((_, observer) => {
        const message = [...document.querySelectorAll(".is-user")].find((item) => item.textContent.includes("/usage"));
        if (!message) return;
        observer.disconnect();
        window.usageHighlighted = Boolean(message.querySelector('[data-skill-command="usage"]'));
      }).observe(document.body, { childList: true, subtree: true });
    });
    showHistory();
    await owner.waitForFunction(() => window.usageHighlighted !== undefined);
    t.assert.equal(await owner.evaluate(() => window.usageHighlighted), true, "the command is highlighted when it first shows");
    await t.screenshot(owner, "06-usage-reopened", { fullPage: false, caption: "Reopening chat shows a sent command highlighted from the start." });
    await owner.unroute("**/eve/v1/web");

    await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
    const mobile = await t.page(member, { locale: "zh", viewport: { width: 375, height: 812 } });
    await mobile.goto(page.url());
    await mobile.getByRole("region", { name: "个人偏好与背景" }).locator("strong", { hasText: "decisions" }).waitFor();
    await mobile.getByText(/内部频道和群聊.*不会透露私人信息.*管理员都看不到/).waitFor();
    const fits = async () => t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth &&
      [...document.querySelectorAll('main textarea, main [role="tab"], main button')].every(el => el.getBoundingClientRect().right <= window.innerWidth)));
    await fits();
    await t.screenshot(mobile, "mobile-context", { fullPage: false, caption: "The formatted notes fit a 375 px viewport." });
    await mobile.goto(web.url + "/skills");
    await mobile.getByRole("heading", { name: "技能与实战场景" }).waitFor();
    await mobile.locator('img[src*="influencer-outreach"]').first().evaluate(image => image.decode());
    await fits();
    await t.screenshot(mobile, "mobile-skills", { fullPage: false, caption: "Playbooks on a 375 px viewport." });
    for (const p of [page, owner, mobile]) t.assert.deepEqual(p.errors, []);
  } finally {
    await web?.stop();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 360_000 });

test("My preferences separates private chat memories from profile notes", async t => {
  const owner = await t.user("Studio owner");
  const team = await t.team(owner, "Maple Studio");
  const member = await t.member(owner, team, "Robin Chen");
  const gateway = localModel();
  await once(gateway, "listening");
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("web-preferences", {
      ...base, ...t.posthog.env, WAKA_MODEL: model, WAKA_E2E_GATEWAY_ORIGIN: "http://127.0.0.1:" + gateway.address().port,
      AI_GATEWAY_API_KEY: "local-fixture", WAKA_E2E_BASE_SANDBOX: "1",
    }, { cleanEnv: true });
    const page = await visitorPage(t, member);
    await page.goto(web.url + "/skills");
    const row = page.getByRole("link", { name: "My preferences", exact: true });
    await page.getByRole("heading", { name: "Skills & Playbooks" }).waitFor({ timeout: 90000 });
    t.assert.equal(await page.getByRole("link", { name: "Skills home" }).count(), 0);
    await t.screenshot(page, "row", { fullPage: false, caption: "My preferences is one click away in the skills list. Skills in the sidebar opens this page, so the list has no row for it." });
    await row.click();
    await page.getByRole("heading", { name: "My preferences", level: 1 }).waitFor();
    t.assert.equal(await row.getAttribute("aria-current"), "page");
    const empty = /No preferences saved yet/;
    await page.getByText(empty).waitFor();
    await t.screenshot(page, "empty", { caption: "A private chat example helps members get started." });
    const chat = await t.page(member);
    await chat.goto(web.url + "/chat");
    await chat.locator(".is-assistant").first().waitFor({ timeout: 90000 });
    async function say(text, reply) {
      const box = chat.getByRole("textbox", { name: "Message Setall" });
      await box.fill(text);
      await box.press("Enter");
      await chat.locator(".is-assistant", { hasText: reply }).waitFor({ timeout: 60000 });
    }
    await say("#e2e save memory " + memory, "Saved format.");
    await say("#e2e remember " + preference, "that format for weekly reports");
    await page.reload();
    await page.getByText(memory, { exact: true }).waitFor();
    await page.getByText(shownPreference, { exact: false }).waitFor();
    await t.screenshot(page, "both", { caption: "Saved memory and profile notes appear under separate headings. Only Profile has an edit link." });
    await page.route("**/my-preferences", route => route.fulfill({ json: { entries: null, notes: preference } }));
    await page.reload();
    await page.getByText("Couldn’t load this section.").waitFor();
    await page.getByText(shownPreference).waitFor();
    await t.screenshot(page, "retry", { caption: "A memory read failure leaves profile notes visible and offers a retry." });
    await page.unroute("**/my-preferences");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByText(memory, { exact: true }).waitFor();
    const events = () => t.posthog.events.filter(e => e.event === "waka_preferences_opened" && e.properties.org_id === team.id);
    await t.waitFor(() => events().length === 1, { message: "Only opening it from its row counts, not reloads" });
    t.assert.equal(events()[0].properties.origin, "skills");
    t.assert.doesNotMatch(JSON.stringify(events()), /weekly reports|decisions/);
    await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
    const mobile = await t.page(member, { locale: "zh", viewport: { width: 375, height: 812 } });
    await mobile.goto(page.url());
    await mobile.getByRole("heading", { name: "我的偏好", level: 1 }).waitFor();
    await mobile.getByText(memory, { exact: true }).waitFor();
    t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(mobile, "mobile", { caption: "The same two sources on a narrow screen in Chinese." });
    const drawer = mobile.getByRole("dialog");
    const openDrawer = () => mobile.locator('[data-sidebar="trigger"]').first().click();
    await openDrawer();
    t.assert.equal(await drawer.getByRole("link", { name: "我的偏好", exact: true }).getAttribute("aria-current"), "page");
    await t.screenshot(mobile, "mobile-drawer", { fullPage: false, caption: "On a phone the row sits in the skills list of the drawer." });
    await drawer.getByRole("button", { name: "技能", exact: true }).click();
    await drawer.getByRole("link", { name: "技能", exact: true }).click();
    await mobile.getByRole("heading", { name: "技能与实战场景" }).waitFor();
    t.assert.equal(new URL(mobile.url()).search, "");
    await openDrawer();
    await drawer.getByRole("link", { name: "我的偏好", exact: true }).click();
    await drawer.waitFor({ state: "hidden" });
    await mobile.getByText(memory, { exact: true }).waitFor();
    await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "en" } });
    const admin = await t.page(owner);
    await admin.goto(page.url());
    await admin.getByText(empty).waitFor();
    t.assert.ok(!(await admin.locator("body").innerText()).includes(memory));
    await say("#e2e forget memory", "Removed format.");
    await page.reload();
    await page.getByText("No personal memories yet.").waitFor();
    await page.getByText(shownPreference, { exact: false }).waitFor();
    await t.screenshot(page, "forgotten", { caption: "Forgetting a personal memory leaves profile notes intact." });
    // In the wide sidebar the skills list has the place of the navigation, and its way back leads to the main pages. Beside the narrow one both are there.
    const back = page.getByRole("button", { name: "Skills", exact: true });
    if (await back.isVisible()) await back.click();
    await page.getByRole("link", { name: "Skills", exact: true }).click();
    await page.getByRole("heading", { name: "Skills & Playbooks" }).waitFor();
    t.assert.equal(await row.getAttribute("aria-current"), null);
    await row.click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.getByRole("region", { name: "Personal context" }).waitFor();
    for (const target of [page, admin, mobile, chat]) t.assert.deepEqual(target.errors, []);
  } finally {
    await web?.stop();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 360_000 });
