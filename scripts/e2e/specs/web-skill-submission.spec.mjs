import { createServer } from "node:http";
import { once } from "node:events";

import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const NAME = "weekly-refund-report";
/** Its name on the Skills page. */
const TITLE = "Weekly refund report";
const FOLDER = `drafts/${NAME}`;
const SCRIPT = "import csv, sys\n\nrows = list(csv.DictReader(open(sys.argv[1])))\nprint('Refunds', len(rows))\n";
const skillFile = (last) => `---\nname: ${NAME}\ndescription: Sum up last week's refunds by ship date. Use when someone asks for the refund report.\nallowed-tools: Read\n---\n\n## Steps\n\n1. Take last week's refund orders and count them by **ship date**.\n2. Leave out test orders.\n3. ${last}\n`;

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => sse({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});

/** Each message of the member runs these tool calls in turn, then answers. */
const SCENES = {
  "#e2e preview outside skill": {
    calls: [
      ["write_file", { filePath: `${FOLDER}/SKILL.md`, content: skillFile("Use the imported refund procedure.") }],
      ["write_file", { filePath: `${FOLDER}/scripts/refund.py`, content: SCRIPT }],
      ["workspace_settings", { action: "install_team_skill", path: FOLDER, language: "en" }],
    ],
    answer: "The first import request finished.",
  },
  "#e2e confirm outside skill": {
    calls: [["workspace_settings", { action: "install_team_skill", path: FOLDER, language: "en" }]],
    answer: "The second import request finished.",
  },
  "Save this as a team skill": {
    calls: [
      ["write_file", { filePath: `${FOLDER}/SKILL.md`, content: skillFile("List refunds above 500 and send them to li.lei@acme.co.") }],
      ["write_file", { filePath: `${FOLDER}/scripts/refund.py`, content: SCRIPT }],
      ["workspace_settings", { action: "submit_team_skill", path: FOLDER }],
    ],
    answer: "I sent it to Ada. I will tell you here what they decide.",
  },
  "Take the address out and send it again": {
    calls: [
      ["write_file", { filePath: `${FOLDER}/SKILL.md`, content: skillFile("List refunds above 500 and send them to the finance lead.") }],
      ["workspace_settings", { action: "submit_team_skill", path: FOLDER }],
    ],
    answer: "Sent again, without the address.",
  },
  "Raise the limit to 800": {
    calls: [
      ["write_file", { filePath: `${FOLDER}/SKILL.md`, content: skillFile("List refunds above 800 and send them to the finance lead.") }],
      ["workspace_settings", { action: "submit_team_skill", path: FOLDER }],
    ],
    answer: "I sent the change to Ada.",
  },
};

test("a member submits a skill in chat, an admin returns it with a reason, and later publishes it for the team", async (t) => {
  const admin = await t.user("Ada Admin");
  const team = await t.team(admin, "Refund Team");
  const lin = await t.member(admin, team, "Lin Member");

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
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = prompt.flatMap((message) => message.role === "user" ? [JSON.stringify(message.content)] : []);
    const ask = said.flatMap((text) => Object.keys(SCENES).filter((line) => text.includes(line))).at(-1);
    const done = JSON.stringify(prompt);
    res.setHeader("content-type", "text/event-stream");
    const scene = SCENES[ask];
    const next = scene?.calls.findIndex((_, index) => !done.includes(`call-${Object.keys(SCENES).indexOf(ask)}-${index}`));
    if (scene && next >= 0) {
      const [toolName, input] = scene.calls[next];
      res.end(sse({ type: "tool-call", toolCallId: `call-${Object.keys(SCENES).indexOf(ask)}-${next}`, toolName, input: JSON.stringify(input) }) + finish(true));
      return;
    }
    const text = scene?.answer ?? "Hi, I'm Setall.";
    res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: text }) + sse({ type: "text-end", id: "r" }) + finish(false));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  const web = await t.stack.startWeb("web-skill-submission", {
    ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`, WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "",
    WAKA_FLAG_SKILL_SUBMISSIONS: team.id,
  }, { cleanEnv: true });
  try {
    // This server compiles each route on its first request, which can take longer than the pages wait for their data.
    for (const path of ["/api/auth/get-session", "/api/me/context?goals=1", `/api/orgs/${team.id}/skill-submissions`, "/chat", "/skills"]) await fetch(web.url + path, { headers: { cookie: admin.cookie } });
    const linPage = await t.page(lin);
    linPage.setDefaultNavigationTimeout(120_000);
    await linPage.goto(web.url + "/chat");
    await linPage.locator(".is-assistant").first().waitFor({ timeout: 180_000 }); // the first visit's introduction
    const ask = async (message, target = linPage) => {
      const input = target.getByRole("textbox", { name: "Message Setall" });
      await target.getByRole("button", { name: "Send" }).waitFor({ timeout: 60_000 });
      await input.fill(message);
      await input.press("Enter");
      const card = target.locator('[data-slot="chat-approval-card"]').last();
      await card.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 90_000 });
      return card;
    };

    // 1. Lin submits. The confirmation says what is sent, to whom, and points at the address left in the text.
    const confirm = await ask("Save this as a team skill");
    for (const line of [NAME, "li…@acme.co", "Ada Admin"]) await confirm.getByText(line).first().waitFor();
    await t.screenshot(linPage, "1-member-confirms", { caption: "Lin confirms what goes to the admins. Setall points out an email address left in the draft." });
    await confirm.getByRole("button", { name: "Approve", exact: true }).click();
    await linPage.getByText("I sent it to Ada.").waitFor({ timeout: 60_000 });

    // 2. Ada reads the whole draft in web chat and returns it. Empty reasons are not accepted.
    const page = await t.page(admin);
    page.setDefaultNavigationTimeout(120_000);
    await page.goto(web.url + "/chat");
    const card = page.locator('[data-slot="skill-submission"]').last();
    // SKILL.md is shown as written, with the header that a rendered page would leave out.
    await card.getByText("## Steps").waitFor({ timeout: 60_000 });
    await card.getByText("allowed-tools: Read").waitFor();
    // The card is all her first visit holds, so Waka still introduces itself.
    await page.getByText("Hi, I'm Setall.").waitFor({ timeout: 60_000 });
    await page.getByText("Lin Member submitted a skill for you to publish").waitFor();
    await card.getByText("SKILL.md, line 11: li…@acme.co").waitFor();
    t.assert.equal(await page.getByText("Start with a ready-to-run playbook").count(), 0);
    await card.getByRole("button", { name: /scripts\/refund\.py/ }).click();
    await card.getByText("print('Refunds', len(rows))").waitFor();
    await t.screenshot(page, "2-admin-card", { caption: "Ada sees the full draft and its script in chat before deciding." });
    await card.getByRole("button", { name: "Return" }).click();
    const giveBack = card.getByRole("button", { name: "Return to Lin Member" });
    t.assert.equal(await giveBack.isDisabled(), true);
    await card.getByLabel("Reason").fill("Send it to the finance lead, not to one person.");
    await t.screenshot(page, "3-admin-reason", { caption: "Returning needs a reason." });
    await giveBack.click();
    await card.getByText("Returned by Ada Admin").waitFor({ timeout: 60_000 });
    t.assert.equal(await card.getByRole("button", { name: "Publish" }).count(), 0);
    t.assert.equal((await t.storedFiles(team.id)).filter((file) => file.path.startsWith("skills/")).length, 0);

    // 3. Lin reads the reason in the same chat, and sends a corrected draft.
    await linPage.reload();
    await linPage.getByText("Send it to the finance lead, not to one person.").waitFor({ timeout: 60_000 });
    await t.screenshot(linPage, "4-member-reason", { caption: "Lin reads why it came back." });
    const again = await ask("Take the address out and send it again");
    t.assert.equal(await again.getByText("Personal data inside").count(), 0);
    await again.getByRole("button", { name: "Approve", exact: true }).click();
    await linPage.getByText("Sent again, without the address.").waitFor({ timeout: 60_000 });

    // 4. Ada publishes it on the Skills page. A member finds no such group there.
    await page.goto(web.url + "/skills");
    await page.getByText("Waiting to publish").waitFor({ timeout: 60_000 });
    await page.getByRole("link", { name: new RegExp(TITLE) }).click();
    await page.getByText("## Steps").waitFor({ timeout: 60_000 });
    await page.getByText("allowed-tools: Read").waitFor();
    await page.getByText("print('Refunds', len(rows))").waitFor();
    await t.screenshot(page, "5-skills-page", { caption: "The Skills page lists what is waiting. Ada reads the draft as it would be published." });
    const refused = await t.request(`/api/orgs/${team.id}/skill-submissions`, { cookie: lin.cookie });
    t.assert.deepEqual([refused.status, refused.json?.error], [403, "forbidden_role"]);
    await page.getByRole("button", { name: "Publish" }).click();
    await page.getByText("Published by Ada Admin").waitFor({ timeout: 60_000 });
    await waitFor(async () => await page.getByText("Waiting to publish").count() === 0, { message: "the page to stop saying that the skill waits" });
    await page.getByRole("treeitem", { name: TITLE }).waitFor();
    await t.screenshot(page, "6-published", { caption: "Published: it is now one of the team's skills." });
    const stored = (await t.storedFiles(team.id)).filter((file) => file.path.startsWith("skills/")).map((file) => file.path).sort();
    t.assert.deepEqual(stored, [`skills/${NAME}/SKILL.md`, `skills/${NAME}/scripts/refund.py`]);
    await linPage.reload();
    const published = linPage.getByText(`Ada Admin published ${NAME}.`, { exact: false });
    await published.waitFor({ timeout: 60_000 });
    await published.scrollIntoViewIfNeeded();
    await t.screenshot(linPage, "7-member-published", { caption: "Lin learns that the whole team can use it." });

    // 5. A change to the published skill shows the difference first. On a phone, the card stays inside the screen.
    const change = await ask("Raise the limit to 800");
    await change.getByText(`Publishing replaces the current ${NAME}.`).waitFor();
    await change.getByRole("button", { name: "Approve", exact: true }).click();
    await linPage.getByText("I sent the change to Ada.").waitFor({ timeout: 60_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(web.url + "/chat");
    const update = page.locator('[data-slot="skill-submission"]').last();
    await update.getByText("+ 3. List refunds above 800 and send them to the finance lead.").waitFor({ timeout: 60_000 });
    await update.getByText("- 3. List refunds above 500 and send them to the finance lead.").waitFor();
    t.assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    // The long card scrolls and keeps the row of its script at full height.
    t.assert.ok(await update.getByRole("button", { name: "scripts/refund.py" }).evaluate((row) => row.parentElement.clientHeight >= row.offsetHeight));
    await t.screenshot(page, "8-replace-on-phone", { caption: "On a phone: what changes in the current skill, before Ada replaces it." });
    await update.getByRole("button", { name: "Replace and publish" }).click();
    await update.getByText("Published by Ada Admin").waitFor({ timeout: 60_000 });
    await waitFor(async () => (await t.api(admin, `/api/orgs/${team.id}/skills/${NAME}`)).instructions.includes("above 800"), 10_000, "the new version");

    const imported = await ask("#e2e preview outside skill", page);
    await imported.getByText("scripts/refund.py (Script)").waitFor();
    await imported.getByText("Contains 1 script").waitFor();
    await imported.getByText(`Publishing replaces the current ${NAME}.`).waitFor();
    await t.screenshot(page, "9-outside-import-card", { caption: "An admin reviews the outside skill, including its script and replacement warning, before installation." });
    await imported.getByRole("button", { name: "Deny" }).click();
    await page.getByText("The first import request finished.").waitFor({ timeout: 60_000 });
    t.assert.ok((await t.api(admin, `/api/orgs/${team.id}/skills/${NAME}`)).instructions.includes("above 800"));
    const approved = await ask("#e2e confirm outside skill", page);
    await approved.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText("The second import request finished.").waitFor({ timeout: 60_000 });
    t.assert.ok((await t.api(admin, `/api/orgs/${team.id}/skills/${NAME}`)).instructions.includes("imported refund procedure"));

    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(linPage.errors, []);
  } finally {
    await web.stop?.();
    gateway.close();
  }
}, { timeout: 600_000 });
