import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test, waitFor } from "../harness.mjs";

test("team requests: review, edit, report, decline, withdraw and mobile settings", async t => {
  const owner = await t.user("Alex Rivera");
  const team = await t.team(owner, "Northwind");
  const recipient = await t.member(owner, team, "Maya Chen");
  const other = await t.member(owner, team, "Leo Park");
  const modelId = "anthropic/claude-sonnet-5.5";
  const title = "Review the renewal pipeline";
  const edited = "Summarize March renewals for the East region only. Include the top three accounts.";
  const result = "Three renewals are due in March. Two are confirmed and one needs a follow-up.";
  let executions = 0;
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200000 }] }],
      providerAliases: {},
    }));
    if (!req.url?.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const user = JSON.stringify(prompt.filter(m => m.role === "user").at(-1));
    const send = user.includes("Send our renewal request") && !JSON.stringify(prompt).includes("send-renewals");
    if (user.includes(edited)) executions++;
    const text = user.includes(edited) ? result : user.includes("Send our renewal request") ? "Sent for review." : "How can I help?";
    const parts = send ? [{ type: "tool-call", toolCallId: "send-renewals", toolName: "send_team_request", input: JSON.stringify({
      title, summary: "Check upcoming renewals in HubSpot and flag accounts that need a follow-up.",
      prompt: "Summarize March renewals across all regions. Include the top three accounts.",
      note: "Please check this before Friday’s account review.", requestedConnectionProvider: "hubspot",
      recipients: [recipient.email, other.email], dueAt: new Date(Date.now() + 86400000).toISOString(),
    }) }] : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: text }, { type: "text-end", id: "r" }];
    parts.push({ type: "finish", finishReason: { unified: send ? "tool-calls" : "stop" },
      providerMetadata: { gateway: { cost: "0.000080" } },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(p => `data: ${JSON.stringify(p)}\n\n`).join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("team-requests", {
      ...env, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const go = (page, path) => page.goto(web.url + path);
    const sender = await t.page(owner, { viewport: { width: 1360, height: 900 } });
    await go(sender, "/chat");
    await sender.getByText("How can I help?", { exact: true }).first().waitFor({ timeout: 60000 });
    const input = sender.getByRole("textbox", { name: "Message Waka" });
    await input.fill("Send our renewal request to Maya and Leo.");
    await input.press("Enter");
    await sender.getByText("Sent for review.").waitFor({ timeout: 60000 });
    const [{ id }] = await t.query('SELECT id FROM team_request WHERE "organizationId" = $1 AND title = $2', [team.id, title]);
    const path = "/team-requests/" + id;
    const outsider = await t.user("Evan Brooks");
    await t.team(outsider, "Other workspace");
    const isolated = await t.page(outsider);
    t.assert.equal((await go(isolated, path)).status(), 404);
    await isolated.getByText("This team request isn't here").waitFor();
    t.assert.equal(await isolated.getByText(title).count(), 0);
    const history = async browser => (await (await browser.request.get(web.url + "/eve/v1/web")).json()).messages;
    const [maya] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, recipient.userId]);
    await t.query(`INSERT INTO connection (id,"organizationId",provider,"ownerMemberId","connectedByUserId","accountLabel",status,
      "remoteUserId","connectedAccountId","providerConfigId","remoteProjectId","updatedAt")
      VALUES ($1,$2,'hubspot',$3,$4,'Northwind Sales','active',$3,'demo','fixture','fixture',now())`,
      [randomUUID(), team.id, maya.id, recipient.userId]);
    const page = await t.page(recipient, { viewport: { width: 1360, height: 900 } });
    t.assert.ok(JSON.stringify(await history(page)).includes(path));
    await go(page, "/account");
    await page.getByRole("link", { name: "Team requests" }).click();
    await page.getByRole("tab", { name: "Sent to you" }).waitFor();
    await page.getByText("Needs you").waitFor();
    await t.screenshot(page, "Inbox", { caption: "A recipient opens Team requests from Settings." });
    await page.getByText(title).click();
    await page.getByRole("button", { name: "Accept and run" }).waitFor();
    await page.getByText("Changes on your side").waitFor();
    t.assert.ok(await page.getByLabel("Don't share").isChecked());
    await page.getByLabel("Full prompt").fill(edited);
    await page.getByLabel("Northwind Sales").check();
    await page.getByRole("button", { name: "Accept with edits" }).waitFor();
    await t.screenshot(page, "Review", { caption: "Maya narrows the prompt and chooses her own account to share." });
    const mobile = await t.page(other, { locale: "zh", viewport: { width: 390, height: 844 } });
    await go(mobile, path);
    await mobile.getByRole("button", { name: "拒绝" }).waitFor();
    t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(mobile, "Mobile", { caption: "Leo reviews the original prompt on a phone in Chinese." });
    t.assert.equal(executions, 0);
    await page.getByRole("button", { name: "Accept with edits" }).click();
    await waitFor(async () => (await t.query('SELECT "reportText" FROM team_request_recipient WHERE "requestId"=$1 AND status=$2',
      [id, "completed"]))[0]?.reportText === result, { message: "recipient run reports back" });
    t.assert.equal(executions, 1);
    await waitFor(async () => JSON.stringify(await history(sender)).includes(result), { message: "report delivered to sender history" });
    const duplicate = await page.request.post(web.url + "/api/orgs/" + team.id + path + "/respond", { data: { decision: "accept" } });
    t.assert.equal(duplicate.status(), 409);
    await go(sender, "/team-requests");
    await sender.getByRole("tab", { name: "You sent" }).click();
    await sender.getByText(title).click();
    await sender.getByText("Who has it").waitFor();
    await sender.getByText(result).waitFor();
    await sender.getByText(edited, { exact: false }).waitFor();
    await t.screenshot(sender, "Sent", { caption: "The sender sees the edited prompt, report and outstanding response." });
    sender.once("dialog", dialog => dialog.accept());
    await sender.getByRole("button", { name: "Withdraw" }).click();
    await sender.getByText("Withdrawn").first().waitFor();
    await go(mobile, path);
    await mobile.getByText("该请求已撤回，无法再接受。").waitFor();
    await t.screenshot(mobile, "Withdrawn", { caption: "Withdrawal closes Leo’s pending request." });
    const decline = randomUUID();
    await t.query(`INSERT INTO team_request (id, "organizationId","senderMemberId","senderUserId",title,summary,prompt,audience)
      SELECT $1,$2,id,$3,'Review the sales forecast','Review the April forecast.','Summarize April sales.','all'
      FROM member WHERE "organizationId"=$2 AND "userId"=$3`, [decline, team.id, owner.userId]);
    await go(page, "/team-requests/" + decline);
    await page.getByRole("button", { name: "Decline" }).click();
    await page.getByText("Declined", { exact: true }).waitFor();
    t.assert.equal(executions, 1);
    t.assert.equal((await go(page, "/team-requests/" + randomUUID())).status(), 404);
    await page.getByText("This team request isn't here").waitFor();
    const observed = () => t.posthog.events.filter(e => e.event === "waka_team_request_changed" && e.properties.org_id === team.id);
    await waitFor(() => observed().length >= 5, { message: "team request outcomes in the local collector" });
    t.assert.deepEqual(observed().map(e => e.properties.action).sort(), ["accepted", "completed", "declined", "sent", "withdrawn"]);
    t.assert.equal(new Set(observed().map(e => e.uuid)).size, 5);
    for (const event of observed()) {
      t.assert.equal(event.properties.$groups.team, team.id);
      for (const secret of [title, edited, result, recipient.email, id]) t.assert.ok(!JSON.stringify(event).includes(secret));
    }
    t.assert.deepEqual([...page.errors, ...sender.errors, ...mobile.errors, ...isolated.errors], []);
  } finally {
    await web?.stop();
    gateway.close();
  }
}, { timeout: 220000 });
