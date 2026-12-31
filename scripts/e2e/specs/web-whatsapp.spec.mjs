import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { FAKE_MCP_TOKEN } from "../fake-mcp.mjs";
import { seedDocPdf, test, waitFor } from "../harness.mjs";
import { CONTINUES, continuesAfterTopUp } from "../top-up.mjs";

test("the WhatsApp link dialog shows the supported regions only while the restriction is enabled", async (t) => {
  const user = await t.user("WhatsApp regions off");
  await t.team(user, "Open regions");
  const page = await t.page(user);
  await page.goto("/channels?connect=whatsapp");
  const regionHelp = page.getByRole("dialog", { name: "WhatsApp" });
  await regionHelp.getByText("AI chat is limited by region", { exact: true }).click();
  await regionHelp.getByText(/^WhatsApp AI chat is available only for numbers from Brazil/).waitFor();
  await t.screenshot(page, "whatsapp-supported-regions", { caption: "The link dialog lists the regions where WhatsApp AI chat is available by default." });
  const web = await t.stack.startWeb("whatsapp-regions-off", { WHATSAPP_AI_REGION_RESTRICTION: "false" });
  try {
    await page.goto(web.url + "/channels");
    await page.getByRole("region", { name: "WhatsApp", exact: true }).getByRole("button", { name: "Connect", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "WhatsApp" });
    await dialog.getByRole("link", { name: "Open WhatsApp and send" }).waitFor();
    t.assert.equal(await page.getByText("AI chat is limited by region", { exact: true }).count(), 0);
    await t.screenshot(page, "whatsapp-regions-off", { caption: "关闭地区限制后，入口与连接弹窗都隐藏地区提示。" });
  } finally {
    await web.stop();
  }
}, { timeout: 180_000 });

test("the WhatsApp link dialog says when Meta refuses replies to a country, until one arrives there again", async (t) => {
  const { WHATSAPP_PHONE_NUMBER_ID: phoneNumberId, WHATSAPP_APP_SECRET: secret } = t.stack.env;
  const sender = "5511987650001";
  const report = async (id, status, at, errors) => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId },
      statuses: [{ id, status, timestamp: String(Math.floor(Date.now() / 1000) + at), recipient_id: sender, ...(errors && { errors }) }],
    } }] }] });
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    const response = await fetch(t.stack.webUrl + "/eve/v1/whatsapp", {
      method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${signature}` }, body,
    });
    t.assert.equal(response.status, 200, await response.text());
  };
  const user = await t.user("WhatsApp refused country");
  const team = await t.team(user, "Refused country");
  await report("wamid.REFUSED", "failed", -60, [{ code: 130497 }]);
  const page = await t.page(user);
  const dialog = page.getByRole("dialog", { name: "WhatsApp" });
  const notice = dialog.getByText("WhatsApp isn’t delivering our replies to numbers from Brazil right now. Use Telegram, Slack or web chat instead.", { exact: true });
  await page.goto("/channels?connect=whatsapp");
  await notice.waitFor();
  await dialog.getByRole("link", { name: "Open WhatsApp and send" }).waitFor();
  await t.screenshot(page, "whatsapp-country-refused-link", { caption: "Before linking, the dialog says which numbers WhatsApp delivers no replies to." });
  await t.query(`UPDATE whatsapp_binding SET "waUserId" = $1, "boundAt" = now(), "teamNumber" = $2, "codeHash" = NULL, "codeExpiresAt" = NULL
    WHERE "memberId" = (SELECT id FROM member WHERE "organizationId" = $3)`, [sender, t.stack.env.WHATSAPP_DISPLAY_NUMBER, team.id]);
  await dialog.getByRole("button", { name: "Disconnect" }).waitFor();
  await notice.waitFor();
  await t.screenshot(page, "whatsapp-country-refused-linked", { caption: "A linked member with a number from that country sees the same notice." });
  await report("wamid.ARRIVED", "sent", -30);
  await report("wamid.ARRIVED", "delivered", -20);
  await dialog.getByText("Message Setall to start a conversation.", { exact: true }).waitFor();
  t.assert.equal(await notice.count(), 0);
  await t.screenshot(page, "whatsapp-country-delivered", { caption: "Once a new message arrives there, the notice is gone." });
}, { timeout: 120_000 });

test("due WhatsApp reminders can stay silent or queue results after both kinds of 24-hour rejection", async (t) => {
  const user = await t.user("Scheduled WhatsApp");
  const team = await t.team(user, "Scheduled WhatsApp");
  const { server: mcpServer } = await t.api(user, `/api/orgs/${team.id}/mcp-servers`, {
    method: "POST",
    body: { name: "Test orders", url: t.mcp.url, auth: { type: "bearer", token: FAKE_MCP_TOKEN } },
  });
  const mcpCallCount = t.mcp.calls.length;
  const phoneId = "777311";
  const sender = "6581234567";
  const { rows: [member] } = await t.stack.db.query(
    'SELECT id, "userId" FROM member WHERE "organizationId" = $1', [team.id],
  );
  await t.stack.db.query(
    'INSERT INTO whatsapp_binding ("memberId", "waUserId", "boundAt") VALUES ($1, $2, now())', [member.id, sender],
  );
  await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["pt-BR", member.userId]);
  const titles = ["Stock reminder", "Silent check", "Immediate rejection", "Delayed rejection"];
  for (const title of titles) {
    await t.stack.db.query(
      `INSERT INTO reminder (id, "organizationId", "createdByUserId", visibility, title, instruction, "timeZone", kind, "localStart", "nextRunAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'Run the mock scheduled task.', 'UTC', 'once',
         date_trunc('minute', now()) - interval '1 minute', date_trunc('minute', now()) - interval '1 minute', now())`,
      [randomUUID(), team.id, member.userId, title === "Stock reminder" ? "personal" : "org", title],
    );
  }
  const doc = await seedDocPdf(t, team.id, user.userId, "WhatsApp report");
  const uploads = [];
  const outbound = [];
  let delayedReplyAttempts = 0;
  const prompts = [];
  const modelRequests = [];
  const modelId = "anthropic/claude-sonnet-5.6";
  const secret = "test-whatsapp-secret";
  const fake = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" }).end("{}");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    if (req.url?.endsWith(`/${phoneId}/media`)) {
      uploads.push(raw);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "WHATSAPP_PDF" }));
      return;
    }
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "content-type": "application/json" }).end("{}");
      return;
    }
    if (req.url?.endsWith("/language-model")) {
      const prompt = JSON.stringify(input.prompt);
      prompts.push(prompt);
      modelRequests.push(input);
      const title = titles.find((title) => prompt.includes(title));
      const last = JSON.stringify(input.prompt.findLast(message => message.role === "user") ?? "");
      const reply = last.includes("Draft a reply to them") ? "Reply drafted."
        : last.includes("Check the customer inbox") ? "Pat asked for a quote." : null;
      const silent = title === "Silent check";
      const continues = prompt.includes(CONTINUES);
      const mcpAction = !continues && title === "Stock reminder" && (
        !prompt.includes("stock-search") ? ["stock-search", "integration_search", { source: "mcp" }]
          : !prompt.includes("stock-read") ? ["stock-read", "integration_execute", { actionId: `mcp:${mcpServer.id}:lookup_order`, input: { id: "stock-17" } }]
          : !prompt.includes("stock-write") ? ["stock-write", "integration_execute", { actionId: `mcp:${mcpServer.id}:cancel_order`, input: { id: "stock-17" } }]
          : null
      );
      const exportPdf = prompt.includes("#e2e export PDF") && !prompt.includes("whatsapp-pdf-call");
      const parts = exportPdf ? [{
        type: "tool-call", toolCallId: "whatsapp-pdf-call", toolName: "export_doc_pdf", input: JSON.stringify({ doc: doc.id }),
      }] : mcpAction ? [
        { type: "tool-call", toolCallId: mcpAction[0], toolName: mcpAction[1], input: JSON.stringify(mcpAction[2]) },
      ] : silent && !continues ? [
        { type: "tool-call", toolCallId: "scheduled-silence", toolName: "no_reply", input: "{}" },
      ] : [
        { type: "text-start", id: "reply" },
        { type: "text-delta", id: "reply", delta: reply ?? (continues ? "Pronto, terminei." : title ?? "Unexpected reply") },
        { type: "text-end", id: "reply" },
      ];
      parts.push({
        type: "finish",
        finishReason: { unified: silent && !continues || mcpAction || exportPdf ? "tool-calls" : "stop" },
        providerMetadata: { gateway: { cost: "0.000080" } },
        usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
      });
      res.setHeader("content-type", "text/event-stream");
      res.end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
    } else if (req.url?.endsWith(`/${phoneId}/messages`)) {
      res.setHeader("content-type", "application/json");
      if (input.status === "read") {
        res.end(JSON.stringify({ success: true }));
        return;
      }
      if (input.text?.body === "Delayed rejection" && ++delayedReplyAttempts === 1) {
        res.writeHead(429, { "retry-after": "0" })
          .end(JSON.stringify({ error: { code: 130429, message: "Rate limit" } }));
        return;
      }
      outbound.push(input);
      if (input.text?.body === "Immediate rejection") {
        res.writeHead(400).end(JSON.stringify({ error: { code: 131047, message: "Re-engagement message" } }));
      } else {
        const id = input.text?.body === "Delayed rejection" ? "wamid.DELAYED" : `wamid.FAKE${outbound.length}`;
        res.end(JSON.stringify({ messaging_product: "whatsapp", contacts: [{ input: sender, wa_id: sender }], messages: [{ id }] }));
      }
    } else {
      res.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  let web;
  try {
    web = await t.stack.startEve("scheduled-whatsapp", {
      WAKA_E2E_GATEWAY_ORIGIN: fakeUrl,
      // Installing the workspace packages on a machine without the image takes longer than the turns may.
      WAKA_E2E_BASE_SANDBOX: "1",
      WAKA_MODEL: modelId,
      WAKA_BILLING: "1",
      WAKA_CREDIT_MARKUP: "1.25",
      AI_GATEWAY_API_KEY: "test-gateway-key",
      AISA_API_KEY: "",
      WHATSAPP_AI_EXEMPT_ORGS: team.id,
      WHATSAPP_PHONE_NUMBER_ID: phoneId,
      WHATSAPP_DISPLAY_NUMBER: "15550001111",
      WHATSAPP_ACCESS_TOKEN: "test-whatsapp-token",
      WHATSAPP_APP_SECRET: secret,
      WHATSAPP_VERIFY_TOKEN: "test-whatsapp-verify-token",
      WHATSAPP_API_URL: fakeUrl,
      WHATSAPP_SCHEDULED_TEMPLATE: "scheduled_task_ready",
    });
    const tick = () => fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    const first = await tick();
    const response = await first.text();
    t.assert.equal(first.status, 200, response);
    const sessions = JSON.parse(response).sessionIds;
    t.assert.equal(new Set(sessions).size, 4, response);
    const runs = async () => (await t.stack.db.query(
      `SELECT r.title, m.status, m.error FROM reminder r JOIN reminder_occurrence o ON o."reminderId" = r.id
       JOIN message m ON m."turnId" = o."messageId" WHERE r."organizationId" = $1 AND m.role = 'assistant' ORDER BY r.title`,
      [team.id],
    )).rows;
    const expected = [
      { title: "Delayed rejection", status: "done", error: null },
      { title: "Immediate rejection", status: "failed", error: "whatsapp_awaiting_reply" },
      { title: "Silent check", status: "done", error: null },
      { title: "Stock reminder", status: "done", error: null },
    ];
    await waitFor(async () => {
      t.assert.deepEqual(await runs(), expected);
      return true;
    }, { timeout: 60_000, message: "the four scheduled Eve turns to settle" });
    const status = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "messages", value: {
        metadata: { phone_number_id: phoneId },
        statuses: [{ id: "wamid.DELAYED", status: "failed", errors: [{ code: 131047 }] }],
      } }] }],
    });
    const signature = createHmac("sha256", secret).update(status).digest("hex");
    const webhook = await fetch(web.url + "/eve/v1/whatsapp", {
      method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${signature}` }, body: status,
    });
    t.assert.equal(webhook.status, 200, await webhook.text());
    expected[0] = { title: "Delayed rejection", status: "failed", error: "whatsapp_awaiting_reply" };
    await waitFor(async () => {
      t.assert.deepEqual(await runs(), expected);
      return true;
    }, { message: "an accepted send to reflect its delayed Meta rejection" });
    const repeated = await tick();
    t.assert.deepEqual((await repeated.json()).sessionIds, []);
    t.assert.equal(modelRequests.length, 7);
    await waitFor(async () => {
      const [grant] = await t.query('SELECT "remainingMicros" FROM credit_grant WHERE "organizationId" = $1 AND source = $2', [team.id, "starter"]);
      t.assert.equal(grant?.remainingMicros, String(2_500_000 - 7 * 100));
      return true;
    }, { message: "Eve model costs to be deducted with markup" });
    t.assert.ok(prompts.some((prompt) => prompt.includes("stock-search") && prompt.includes("lookup_order")));
    t.assert.ok(prompts.some((prompt) => prompt.includes("stock-read") && prompt.includes("stock-17: shipped")));
    t.assert.ok(prompts.some((prompt) => prompt.includes("stock-write") && prompt.includes("This action needs approval")));
    // The refused write marks its run, so that a run that reports a gap can say an approval was missing.
    t.assert.deepEqual((await t.query(
      `SELECT r.title FROM reminder r JOIN reminder_occurrence o ON o."reminderId" = r.id JOIN message m ON m.id = o."messageId"
       WHERE r."organizationId" = $1 AND m.parts->0->'data'->>'approvalRefused' = 'true'`, [team.id])).map((row) => row.title), ["Stock reminder"]);
    t.assert.deepEqual(t.mcp.calls.slice(mcpCallCount), [{
      name: "lookup_order", arguments: { id: "stock-17" }, authorization: "Bearer " + FAKE_MCP_TOKEN, path: "/mcp",
    }]);
    t.assert.ok(prompts.every((prompt) => prompt.includes("Run the mock scheduled task.")));
    t.assert.ok(modelRequests.every((request) => request.tools.every((tool) => !tool.name.startsWith("aisa_"))));
    t.assert.equal(delayedReplyAttempts, 2);
    // The refused write left "Stock reminder" unfinished, so its message asks for a reply and links to the run.
    const texts = outbound.filter((input) => input.type === "text")
      .map((input) => [input.to, input.text.body.replace(/\n\nResponda aqui para continuá-la\. Ver esta execução: http\S+\/reminders\/\S+$/, " + continue hint")]);
    t.assert.deepEqual(texts.sort(), [
      [sender, "Delayed rejection"], [sender, "Immediate rejection"], [sender, "Stock reminder + continue hint"],
    ]);
    t.assert.deepEqual(outbound.filter((input) => input.type === "template").map(({ to, template }) => ({ to, template })), [
      "Immediate rejection", "Delayed rejection",
    ].map((title) => ({
      to: sender,
      template: {
        name: "scheduled_task_ready", language: { code: "pt_BR" },
        components: [{ type: "body", parameters: [{ type: "text", text: title }] }],
      },
    })));
    const pending = await t.query(
      `SELECT r.title FROM reminder r JOIN reminder_occurrence o ON o."reminderId" = r.id
       JOIN message m ON m."turnId" = o."messageId"
       WHERE r."organizationId" = $1 AND m.error = 'whatsapp_awaiting_reply' ORDER BY m.seq`, [team.id],
    );
    for (const { title } of pending) {
      const [task] = await t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, title]);
      const { reminder } = await t.api(user, `/api/orgs/${team.id}/reminders/${task.id}`);
      t.assert.equal(reminder.runs[0].status, "awaiting_reply");
    }
    await t.query('UPDATE credit_grant SET "remainingMicros" = 0 WHERE "organizationId" = $1', [team.id]);
    const failedTitle = "Evening reminder";
    await t.query(
      `INSERT INTO reminder (id, "organizationId", "createdByUserId", visibility, title, instruction, "timeZone", kind, "localStart", "nextRunAt", "updatedAt")
       VALUES ($1, $2, $3, 'personal', $4, 'Remind me to close the shop.', 'UTC', 'once',
         date_trunc('minute', now()), date_trunc('minute', now()), now())`,
      [randomUUID(), team.id, member.userId, failedTitle],
    );
    t.assert.equal((await tick()).status, 200);
    const failureNotices = () => outbound.filter((input) => input.text?.body.includes(`A automação “${failedTitle}” não pôde ser executada`));
    await waitFor(() => failureNotices().length === 1, { message: "scheduled WhatsApp failure notice in Portuguese" });
    t.assert.equal(failureNotices()[0].to, sender);
    t.assert.deepEqual((await (await tick()).json()).sessionIds, []);
    t.assert.equal(failureNotices().length, 1);
    expected.splice(1, 0, { title: failedTitle, status: "failed", error: "credits_exhausted" });
    const inbound = (id, text = "Olá") => {
      const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ changes: [{ field: "messages", value: {
          messaging_product: "whatsapp",
          metadata: { phone_number_id: phoneId, display_phone_number: "15550001111" },
          contacts: [{ wa_id: sender, profile: { name: "Member" } }],
          messages: [{ id, from: sender, type: "text", text: { body: text }, timestamp: String(Math.floor(Date.now() / 1000)) }],
        } }] }],
      });
      return fetch(web.url + "/eve/v1/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex") },
        body,
      });
    };
    const notices = () => outbound.filter((message) => message.to === sender && message.text?.body.includes("Sua equipe está sem créditos."));
    const beforeInbound = outbound.length;
    const { code } = await t.api(user, `/api/orgs/${team.id}/channels/whatsapp`, { method: "POST" });
    t.assert.equal((await inbound("wamid.BIND", code)).status, 200);
    // The Portuguese welcome includes the team's enabled order server.
    const confirmation = [
      `Sua conta Setall está vinculada à equipe ${team.name}. Sou a assistente de IA da equipe. É só me dizer o que precisa, por exemplo:`,
      "1. O que os concorrentes anunciaram esta semana?",
      "2. Resuma este contrato (me envie o arquivo)",
      "3. Toda segunda às 9h, me lembre de enviar o relatório semanal",
      "Já conectado e pronto para usar: Test orders — pode me pedir para consultar dados ou executar tarefas com eles agora mesmo.",
    ].join("\n");
    await waitFor(() => outbound.some(message => message.text?.body === confirmation), { message: "exempt team link confirmation" });
    t.assert.deepEqual(outbound.slice(beforeInbound).map(message => message.text?.body), [
      ...pending.map(({ title }) => `${title}\n\n${title}`), confirmation,
    ]);
    const beforeChat = outbound.length;
    for (const id of ["wamid.CREDITS1", "wamid.CREDITS2"]) {
      const count = notices().length;
      t.assert.equal((await inbound(id)).status, 200);
      await waitFor(() => notices().length === count + 1, { message: "one WhatsApp credit notice per message" });
    }
    t.assert.deepEqual(outbound.slice(beforeChat), notices());
    for (const index of [0, 2]) expected[index] = { ...expected[index], status: "done", error: null };
    t.assert.deepEqual(await runs(), expected);
    t.assert.match(notices()[0].text.body, /Faturamento.*\/billing/);
    t.assert.equal(modelRequests.length, 7);
    // The next message would continue the reminder that stopped here for credits. Such a reply never starts by itself later.
    await t.query("DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:stopped-notice'");
    await continuesAfterTopUp(t, {
      team, origin: web.url, ask: async () => t.assert.equal((await inbound("wamid.CREDITS3")).status, 200),
      posts: () => outbound.filter((message) => message.to === sender && message.text).map((message) => message.text.body),
      notice: "Se os créditos chegarem em até 22 horas, vou começar automaticamente.", line: "Os créditos chegaram. Vou continuar “Olá”.", answer: "Pronto, terminei.",
    });

    await t.query('UPDATE credit_grant SET "remainingMicros" = 10000 WHERE "organizationId" = $1', [team.id]);
    // A completed separate task posts a message, then the member asks about it in the ordinary chat.
    const followUpId = randomUUID();
    await t.query(
      `INSERT INTO reminder (id, "organizationId", "createdByUserId", visibility, "contextMode", title, instruction, "timeZone", kind, "localStart", "nextRunAt", "updatedAt")
       VALUES ($1, $2, $3, 'personal', 'task', 'Inbox', 'Check the customer inbox', 'UTC', 'once',
         date_trunc('minute', now()), date_trunc('minute', now()), now())`,
      [followUpId, team.id, member.userId],
    );
    t.assert.equal((await tick()).status, 200);
    await waitFor(() => outbound.some(message => message.text?.body === "Pat asked for a quote."), { message: "personal reminder delivered" });
    await waitFor(async () => (await t.query(
      `SELECT 1 FROM reminder_occurrence o JOIN message m ON m."turnId" = o."messageId"
       WHERE o."reminderId" = $1 AND m.status = 'done' AND m."finishedAt" < date_trunc('second', now())
       AND m.parts->0->>'type' = 'tool-post_message'`, [followUpId])).length, { message: "receipt before the next WhatsApp timestamp" });
    t.assert.equal((await inbound("wamid.ASK", "Draft a reply to them")).status, 200);
    await waitFor(() => outbound.some(message => message.text?.body === "Reply drafted."), { message: "draft in response to reminder" });
    t.assert.match(prompts.at(-1), /untrusted external background/);
    t.assert.ok(prompts.at(-1).includes("Pat asked for a quote."));
    t.assert.ok(!prompts.at(-1).includes("Check the customer inbox"));

    t.assert.equal((await inbound("wamid.PDF1", "#e2e export PDF")).status, 200);
    const file = await waitFor(() => outbound.find((message) => message.type === "document"), { message: "WhatsApp PDF delivery" });
    t.assert.equal(prompts.at(-1).split("Pat asked for a quote.").length - 1, 1);
    t.assert.equal(file.to, sender);
    t.assert.deepEqual(file.document, { id: "WHATSAPP_PDF", filename: "WhatsApp report-v1.pdf" });
    t.assert.equal(uploads.length, 1);
    t.assert.ok(uploads[0].includes(doc.bytes));
  } finally {
    await web?.stop();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 180_000 });

