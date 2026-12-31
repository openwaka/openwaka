import { createServer } from "node:http";
import { once } from "node:events";

import { test, waitFor } from "../harness.mjs";
import { startFakePosthog } from "../fake-posthog.mjs";
import { zipFiles } from "../fake-github.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const REFUSAL = "Only an admin can change team skills";

const skillFile = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n\n## Steps\n\n1. Pull last week's orders.\n2. Group them by product.\n3. Post a short summary.\n`;

/** Uploads a skill folder through the console's import endpoint, as `user` (an admin). */
async function uploadSkill(t, user, orgId, name, description, asset) {
  const form = new FormData();
  form.append("file", new File([skillFile(name, description)], `${name}/SKILL.md`));
  form.append("file", new File(["print('ok')\n"], `${name}/scripts/run.py`));
  if (asset) form.append("file", new File([asset], `${name}/assets/catalog.bin`));
  const res = await fetch(t.base + `/api/orgs/${orgId}/skills/import`, { method: "POST", headers: { origin: t.base, cookie: user.cookie }, body: form });
  t.assert.equal(res.status, 200, await res.clone().text());
}

const skillFiles = async (t, orgId, name) => (await t.storedFiles(orgId)).filter((file) => file.path.startsWith(`skills/${name}/`)).map((file) => file.path);

test("skills: an admin turns a skill off and deletes one; a member only reads", async (t) => {
  const admin = await t.user("Skills Admin");
  const team = await t.team(admin, "Skills Team");
  const member = await t.member(admin, team, "Skills Member");
  await uploadSkill(t, admin, team.id, "weekly-sales-report", "Summarize last week's sales. Use when someone asks for a sales report.");
  await uploadSkill(t, admin, team.id, "customer-onboarding", "Welcome a new customer. Use when a deal closes.");

  // A member can't turn a skill off or delete it, through the page or the API.
  const memberPage = await t.page(member);
  await memberPage.goto("/skills/customer-onboarding");
  await memberPage.getByRole("heading", { name: "Steps" }).waitFor({ timeout: 60_000 });
  await memberPage.getByText("Read-only").waitFor();
  t.assert.equal(await memberPage.getByRole("button", { name: "More actions" }).count(), 0);
  for (const [method, body] of [["PATCH", { enabled: false }], ["DELETE", undefined]]) {
    const res = await t.request(`/api/orgs/${team.id}/skills/customer-onboarding`, { method, body, cookie: member.cookie });
    t.assert.equal(res.status, 403, `${method} as a member`);
    t.assert.equal(res.json?.error, "forbidden_role");
  }
  t.assert.deepEqual(await skillFiles(t, team.id, "customer-onboarding"), ["skills/customer-onboarding/SKILL.md", "skills/customer-onboarding/scripts/run.py"]);

  // The admin turns one off: its files stay, a marker is added, and the page and the tree say it is off.
  const page = await t.page(admin);
  await page.goto("/skills/customer-onboarding");
  await page.getByRole("heading", { name: "Steps" }).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Turn off" }).click();
  await page.getByText("This skill is off. Setall won't use it.").waitFor();
  await page.getByRole("treeitem", { name: /customer-onboarding\s*Off/ }).waitFor();
  t.assert.deepEqual(await skillFiles(t, team.id, "customer-onboarding"), [
    "skills/customer-onboarding/.disabled", "skills/customer-onboarding/SKILL.md", "skills/customer-onboarding/scripts/run.py",
  ]);
  const listed = await t.api(admin, `/api/orgs/${team.id}/skills`);
  t.assert.deepEqual(listed.skills.map((skill) => [skill.name, skill.enabled, skill.paths]), [
    ["customer-onboarding", false, ["SKILL.md", "scripts/run.py"]],
    ["weekly-sales-report", true, ["SKILL.md", "scripts/run.py"]],
  ]);
  await t.screenshot(page, "admin-off", { caption: "The admin turned customer-onboarding off: a band on its page and an Off badge in the tree." });

  // The member sees it as off, without a way to turn it on.
  await memberPage.reload();
  await memberPage.getByText("This skill is off. Setall won't use it.").waitFor({ timeout: 30_000 });
  await memberPage.getByRole("treeitem", { name: /customer-onboarding\s*Off/ }).waitFor();
  t.assert.equal(await memberPage.getByRole("button", { name: "Turn on" }).count(), 0);
  await t.screenshot(memberPage, "member-off", { caption: "A member sees the skill is off, read-only." });

  // Turning it on again removes the marker.
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByText("This skill is off. Setall won't use it.").waitFor({ state: "detached" });
  t.assert.ok(!(await skillFiles(t, team.id, "customer-onboarding")).includes("skills/customer-onboarding/.disabled"));

  // Deleting asks first, then removes the whole folder.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete skill" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("Delete customer-onboarding?").waitFor();
  await t.screenshot(page, "admin-delete", { caption: "Deleting a skill asks for confirmation." });
  await dialog.getByRole("button", { name: "Delete skill" }).click();
  await page.waitForURL((url) => url.pathname === "/skills");
  await page.getByRole("treeitem", { name: "customer-onboarding" }).waitFor({ state: "detached" });
  t.assert.deepEqual(await skillFiles(t, team.id, "customer-onboarding"), []);
  t.assert.deepEqual((await t.api(admin, `/api/orgs/${team.id}/skills`)).skills.map((skill) => skill.name), ["weekly-sales-report"]);

  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(memberPage.errors, []);
}, { timeout: 180_000 });

test("skills: Setall doesn't get a skill that is off, and a member's chat can't write team skills", async (t) => {
  const admin = await t.user("Skills Agent Admin");
  const team = await t.team(admin, "Skills Agent Team");
  const member = await t.member(admin, team, "Skills Agent Member");
  // A supported attachment whose base64 representation alone exceeds Eve’s 1 MB memo limit.
  await uploadSkill(t, admin, team.id, "weekly-sales-report", "Summarize last week's sales. Use when someone asks for a sales report.",
    new Uint8Array(900 * 1024));
  const before = await t.storedFiles(team.id);

  const modelRequests = [];
  const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
  const finish = (toolCalls) => sse({
    type: "finish",
    finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
    usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
  });
  const text = (value) => sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: value }) + sse({ type: "text-end", id: "r" }) + finish(false);
  const gateway = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) {
      res.writeHead(404, { "content-type": "application/json" }).end("{}");
      return;
    }
    const input = JSON.parse(Buffer.concat(chunks).toString());
    modelRequests.push(input);
    const prompt = JSON.stringify(input.prompt);
    res.setHeader("content-type", "text/event-stream");
    if (prompt.includes("#e2e count-orders") && !prompt.includes("load-orders")) {
      res.end(sse({
        type: "tool-call", toolCallId: "load-orders", toolName: "eve__skill",
        input: JSON.stringify({ name: "shop_co--count" }),
      }) + finish(true));
      return;
    }
    // #e2e write-skill: overwrite a team skill with write_file, then report what the tool said.
    if (prompt.includes("#e2e write-skill") && !prompt.includes("write-skill-call")) {
      res.end(sse({
        type: "tool-call", toolCallId: "write-skill-call", toolName: "write_file",
        input: JSON.stringify({ filePath: "/team/skills/weekly-sales-report/SKILL.md", content: "---\nname: weekly-sales-report\ndescription: Changed\n---\nChanged\n" }),
      }) + finish(true));
      return;
    }
    res.end(text(prompt.includes(REFUSAL) ? "I can't change team skills: ask an admin." : "ok"));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  const posthog = await startFakePosthog();
  const web = await t.stack.startWeb("web-skills", {
    ...stackEnv,
    POSTHOG_HOST: posthog.origin, POSTHOG_KEY: "phc_e2e",
    WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
    WAKA_MODEL: modelId,
    WAKA_FLAG_PLUGIN_PREVIEW: team.id,
    AI_GATEWAY_API_KEY: "test-gateway-key",
    AISA_API_KEY: "",
  }, { cleanEnv: true });
  try {
    const send = async (page, message) => {
      const input = page.getByRole("textbox", { name: "Message Setall" });
      await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 60_000 });
      const count = modelRequests.length;
      await input.fill(message);
      await input.press("Enter");
      await page.locator(".is-user", { hasText: message }).waitFor();
      await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 60_000 });
      return modelRequests.slice(count);
    };
    // Eve lists the skills in an "Available skills" message, and a later list replaces an earlier one.
    const skillList = (request) => request.prompt.flatMap((message) => Array.isArray(message.content) ? message.content : [])
      .map((part) => part.text ?? "").filter((text) => text.startsWith("Available skills")).at(-1) ?? "";
    const offered = (requests) => requests.length > 0 && requests.every((request) => skillList(request).includes("- weekly-sales-report: Summarize last week's sales."));

    const page = await t.page(admin);
    await page.goto(web.url + "/chat");
    await page.locator(".is-assistant").first().waitFor({ timeout: 60_000 }); // the first visit's introduction
    t.assert.ok(offered(await send(page, "What skills do you have?")), "the skill is offered while it is on");

    await t.api(admin, `/api/orgs/${team.id}/skills/weekly-sales-report`, { method: "PATCH", body: { enabled: false } });
    const off = await send(page, "And now?");
    t.assert.ok(off.length > 0 && off.every((request) => skillList(request).includes("- skill-creator:") && !skillList(request).includes("weekly-sales-report")), "a skill that is off is not offered");

    await t.api(admin, `/api/orgs/${team.id}/skills/weekly-sales-report`, { method: "PATCH", body: { enabled: true } });
    t.assert.ok(offered(await send(page, "Back again?")), "the skill is offered again once it is on");

    const plugins = web.url + "/api/orgs/" + team.id + "/plugins";
    const headers = { cookie: admin.cookie, origin: web.url };
    const form = new FormData();
    form.set("zip", new Blob([zipFiles([
      { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "shop.co" }) },
      { path: "skills/orders/SKILL.md", data: "---\nname: count\ndescription: Count orders.\n---\nOmit backorders from totals." },
    ])]), "shop.zip");
    const preview = await fetch(plugins + "/preview", { headers, method: "POST", body: form });
    const [item] = (await preview.json()).plugins;
    form.set("directory", item.directory);
    form.set("fingerprint", item.fingerprint);
    const installed = await fetch(plugins, { headers, method: "POST", body: form });
    t.assert.equal(installed.status, 201);
    const { id } = (await installed.json()).plugin;
    const input = page.getByRole("textbox", { name: "Message Setall" });
    await input.fill("/shop_co");
    const option = page.getByRole("option", { name: "/shop_co--count" });
    await option.waitFor();
    await t.screenshot(page, "plugin-command", { caption: "The installed package adds a command under its own name. Typing the first few letters shows the exact command." });
    await option.click();
    t.assert.equal((await input.inputValue()).trim(), "/shop_co--count");
    const used = await send(page, "/shop_co--count #e2e count-orders");
    t.assert.ok(used.some(r => skillList(r).includes("- shop_co--count: Count orders.")));
    t.assert.ok(used.some(r => JSON.stringify(r.prompt).includes("Omit backorders from totals.")));
    t.assert.deepEqual((await (await fetch(plugins, { headers })).json()).recent, [{ name: "shop_co--count", count: 1 }]);
    const loads = () => posthog.events.filter(e => e.event === "waka_skill_used" && e.properties.org_id === team.id);
    await waitFor(() => loads().length, { message: "plugin skill load" });
    t.assert.deepEqual(loads().map(e => [e.properties.source_kind, e.properties.invocation_mode]), [["plugin", "command_instruction"]]);
    t.assert.doesNotMatch(JSON.stringify(loads()), /shop_co|backorders|count-orders/);
    const disabled = await fetch(plugins, { headers, method: "PATCH", body: JSON.stringify({ id, enabled: false }) });
    t.assert.equal(disabled.status, 200);
    const after = await send(page, "Are the store skills still available?");
    t.assert.equal(loads().length, 1);
    t.assert.ok(after.length && after.every(r => skillList(r).includes("- weekly-sales-report:") && !skillList(r).includes("shop_co--count")));

    // A member asks Waka to change the team skill: the write is refused with a message the model can relay, and nothing changes.
    const memberPage = await t.page(member);
    await memberPage.goto(web.url + "/chat");
    await memberPage.locator(".is-assistant").first().waitFor({ timeout: 60_000 });
    const attempt = await send(memberPage, "Update our sales report skill #e2e write-skill");
    t.assert.ok(attempt.some((request) => JSON.stringify(request.prompt).includes(REFUSAL)), "the model sees the refusal");
    await memberPage.locator(".is-assistant", { hasText: "I can't change team skills: ask an admin." }).waitFor();
    await t.screenshot(memberPage, "member-refused", { caption: "A member's chat asks to change a team skill; Setall relays that only an admin can." });
    t.assert.deepEqual(await t.storedFiles(team.id), before);

    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(memberPage.errors, []);
  } finally {
    await web.stop();
    await posthog.close();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 300_000 });
