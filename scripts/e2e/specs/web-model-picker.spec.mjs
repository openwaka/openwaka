import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const models = {
  "Workspace default": ["Gemini 4 Neon", "google/gemini-4-neon"],
  "Your personal default": ["Claude Opus 5.6", "anthropic/claude-opus-5.6"],
  "!fast": ["Gemini 3.8 Flash", "google/gemini-3.8-flash"],
  "!deep": ["GPT-6.3 Astra", "openai/gpt-6.3-astra"],
};

/** Answers every request with its `#e2e <marker>` and keeps the model it asked for. `hold` delays the reply to a marker. */
async function modelGateway(hold = {}) {
  const calls = [];
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      const ids = ["anthropic/claude-sonnet-5.6", "anthropic/claude-haiku-5.5", ...Object.values(models).map(([, id]) => id)];
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: ids.map(slug => {
          const [provider, providerModelId] = slug.split("/");
          return { slug, providers: [{ provider, providerModelId, contextWindowTokens: 200_000 }] };
        }), providerAliases: {},
      }));
      return;
    }
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const latest = JSON.stringify(prompt.findLast(message => message.role === "user"));
    const marker = latest.match(/#e2e (\w+)/)?.[1] ?? "intro";
    calls.push({ marker, model: req.headers["ai-language-model-id"] });
    await hold[marker];
    const parts = [
      { type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "Received " + marker },
      { type: "text-end", id: "r" }, { type: "finish", finishReason: { unified: "stop" },
        usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } },
    ];
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => `data: ${JSON.stringify(part)}\n\n`).join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  return { calls, gateway };
}

test("model settings survive reload and commands route only the requested Web reply", async t => {
  const user = await t.user("Models Admin");
  const team = await t.team(user, "Models Team");
  const { calls, gateway } = await modelGateway();
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-model-picker", {
      ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      // Other offline suites can leave a one-model catalog in Eve's five-minute build cache.
      // Deliberately reverse the command defaults so the request headers prove the saved overrides won.
      WAKA_MODEL: models["Your personal default"][1], WAKA_MODEL_CONTEXT_TOKENS: "200000",
      WAKA_MODEL_FAST: models["!deep"][1], WAKA_MODEL_FAST_CONTEXT_TOKENS: "200000",
      WAKA_MODEL_DEEP: models["!fast"][1], WAKA_MODEL_DEEP_CONTEXT_TOKENS: "200000",
      WAKA_BILLING: "1", WAKA_MODEL_BASE_URL: "", AI_GATEWAY_API_KEY: "test-gateway-key",
    }, { cleanEnv: true });
    const page = await t.page(user);
    await page.goto(web.url + "/settings");
    const picker = name => page.getByRole("combobox", { name, exact: true });
    const free = page.getByRole("region", { name: "Model", exact: true });
    await free.getByText(/Free teams use Claude Sonnet 5.6/).waitFor({ timeout: 60_000 });
    t.assert.equal(await free.getByRole("combobox").count(), 0);
    t.assert.equal(await free.getByRole("link").getAttribute("href"), "/billing");
    await t.screenshot(page, "free-settings", { caption: "Free teams see their model and a link to Billing." });
    await page.goto(web.url + "/chat");
    await page.locator(".is-assistant").filter({ hasText: "Received intro" }).waitFor({ timeout: 60_000 });
    const draft = page.getByRole("textbox", { name: "Message Waka" });
    await draft.fill("!");
    t.assert.equal(await page.getByRole("listbox", { name: "Reply model" }).count(), 0);
    await draft.fill("");
    await t.query(`INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros", "stripeInvoiceId")
      VALUES ($1, $1, 'top_up', 1000000, 1000000, $1)`, [team.id]);
    await page.goto(web.url + "/settings");
    for (const [name, [model]] of Object.entries(models)) {
      await picker(name).click({ timeout: 60_000 });
      const [saved] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith(`/api/orgs/${team.id}/model-settings`) && r.request().method() === "PATCH"),
        page.getByRole("option", { name: model, exact: true }).click({ timeout: 10_000 }),
      ]);
      t.assert.equal(saved.status(), 200);
      await page.getByRole("listbox").waitFor({ state: "hidden" });
      await picker(name).filter({ hasText: model }).waitFor();
    }
    await page.reload();
    for (const [name, [model]] of Object.entries(models)) await picker(name).filter({ hasText: model }).waitFor();
    await t.screenshot(page, "settings", { caption: "Saved personal, workspace and per-reply models after reloading Settings." });
    const member = await t.member(user, team, "Models Member");
    const memberPage = await t.page(member);
    await memberPage.goto(web.url + "/settings");
    const section = memberPage.getByRole("region", { name: "Model", exact: true });
    await section.getByRole("combobox", { name: "Your personal default" }).waitFor();
    t.assert.equal(await section.getByRole("combobox").count(), 1);
    for (const key of ["Workspace default", "!fast", "!deep"]) await section.getByText(models[key][0], { exact: true }).waitFor();
    await t.screenshot(memberPage, "member-settings", { caption: "Members see the workspace and command models and can edit only their own choice." });
    t.assert.deepEqual(memberPage.errors, []);
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "Message Waka" });
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: "Received intro" }).waitFor({ timeout: 60_000 });
    await input.fill("!");
    const menu = page.getByRole("listbox", { name: "Reply model" });
    await menu.getByText("Gemini 3.8 Flash").waitFor();
    await menu.getByText("GPT-6.3 Astra").waitFor();
    await t.screenshot(page, "menu", { caption: "The command menu shows the two models chosen by the admin." });
    await input.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await input.fill("");
    await input.fill("!");
    await menu.waitFor();
    await input.press("ArrowUp");
    await input.press("Enter");
    t.assert.equal(await input.inputValue(), "!deep ");
    for (const marker of ["fast", "deep", "plain"]) {
      if (marker === "plain") await input.fill("#e2e plain");
      else {
        await input.fill("#e2e " + marker + " !");
        await menu.waitFor();
        if (marker === "fast") {
          await input.press("ArrowDown");
          await input.press("Tab");
        } else await menu.getByText("!deep").click();
        t.assert.equal(await input.inputValue(), `#e2e ${marker} !${marker} `);
        await page.locator(`[data-slot="composer-skill-mirror"] [data-model-command="${marker}"]`).waitFor();
        if (marker === "fast") await t.screenshot(page, "composer", { caption: "A command can follow the request in the composer." });
      }
      await input.press("Enter");
      await replies.filter({ hasText: "Received " + marker }).waitFor({ timeout: 60_000 });
      if (marker !== "plain") await page.locator(`.is-user [data-model-command="${marker}"]`).waitFor();
    }
    t.assert.deepEqual(calls.filter(c => c.marker !== "intro"), [
      { marker: "fast", model: models["!fast"][1] }, { marker: "deep", model: models["!deep"][1] },
      { marker: "plain", model: models["Your personal default"][1] },
    ]);
    await t.screenshot(page, "messages", { caption: "The next ordinary reply uses the personal model again." });
    await page.goto(web.url + "/settings");
    for (const [name, [model]] of Object.entries(models)) await picker(name).filter({ hasText: model }).waitFor();
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 240_000 });

const [SONNET, OPUS] = ["anthropic/claude-sonnet-5.6", "anthropic/claude-opus-5.6"];

/** A team on the default models with billing on, its chat page and what the tests of the message box do there. */
async function composer(t, run) {
  const user = await t.user("Composer Admin");
  const team = await t.team(user, "Composer Team");
  let release;
  const { calls, gateway } = await modelGateway({ slow: new Promise(resolve => { release = resolve; }) });
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-model-picker", {
      ...stackEnv, ...t.posthog.env, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: "", WAKA_MODEL_CONTEXT_TOKENS: "200000", WAKA_MODEL_FAST: "", WAKA_MODEL_FAST_CONTEXT_TOKENS: "200000",
      WAKA_MODEL_DEEP: "", WAKA_MODEL_DEEP_CONTEXT_TOKENS: "200000",
      WAKA_BILLING: "1", WAKA_MODEL_BASE_URL: "", AI_GATEWAY_API_KEY: "test-gateway-key",
    }, { cleanEnv: true });
    const page = await visitorPage(t, user, { viewport: { width: 1280, height: 800 } });
    const popup = page.getByRole("dialog", { name: "Reply model" }), picker = page.getByRole("button", { name: /^Reply model: / });
    const tier = name => page.getByRole("button", { name: "Reply model: " + name, exact: true });
    await run({
      user, team, page, popup, picker, tier, release,
      input: page.getByRole("textbox", { name: "Message Waka" }), replies: page.locator(".is-assistant"),
      modelOf: marker => t.waitFor(() => calls.find(call => call.marker === marker)?.model, { timeout: 60_000, message: `a model call for ${marker}` }),
      upgrade: () => t.query(`INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros", "stripeInvoiceId")
        VALUES ($1, $1, 'top_up', 1000000, 1000000, $1)`, [team.id]),
      openChat: async target => {
        const settings = target.waitForResponse(r => r.url().endsWith(`/api/orgs/${team.id}/model-settings`), { timeout: 90_000 });
        await target.goto(web.url + "/chat");
        t.assert.equal((await settings).status(), 200);
        await target.locator(".is-assistant").filter({ hasText: "Received intro" }).waitFor({ timeout: 60_000 });
      },
      pickSmart: async () => {
        await picker.click();
        await popup.getByRole("button", { name: "Smart" }).click();
        await tier("Smart").waitFor();
        await page.keyboard.press("Escape");
        await popup.waitFor({ state: "hidden" });
      },
      /** Sends what `act` submits and returns the message as the server got it. */
      sent: async act => {
        const [request] = await Promise.all([
          page.waitForRequest(r => r.method() === "POST" && new URL(r.url()).pathname === "/eve/v1/web"), act(),
        ]);
        return request.postDataJSON().messages.at(-1);
      },
    });
  } finally {
    release();
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}

test("the composer sends one message with the deep model, and a Free team cannot", t => composer(t,
  async ({ team, page, popup, picker, tier, input, replies, modelOf, upgrade, openChat, sent }) => {
    // Free team: no picker, and a request that claims the deep model gets the usual one.
    await openChat(page);
    await input.fill("Hello");
    t.assert.equal(await picker.count(), 0);
    await t.screenshot(page, "composer-free", { caption: "A Free team has no model picker in the message box." });
    await input.fill("");
    const forged = await page.evaluate(async () => {
      const response = await fetch("/eve/v1/web", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        id: "chat", messages: [{ id: crypto.randomUUID(), role: "user", metadata: { modelTier: "smart" }, parts: [{ type: "text", text: "#e2e forged" }] }],
      }) });
      await response.text();
      return response.status;
    });
    t.assert.equal(forged, 200);
    t.assert.equal(await modelOf("forged"), SONNET);

    await upgrade();
    await openChat(page);
    await tier("Balanced").click();
    const slider = popup.getByRole("slider", { name: "Reply model" }), track = popup.locator("[data-slot=model-slider]");
    const shows = async (name, model, price) => {
      await popup.getByText(model, { exact: true }).waitFor();
      t.assert.equal(await slider.getAttribute("aria-valuetext"), `${name}, ${model}`);
      t.assert.equal(await popup.locator("[data-price]").getAttribute("data-price"), price);
    };
    const balanced = () => shows("Balanced", "Claude Sonnet 5.6", "2");
    const smartest = () => shows("Smart", "Claude Opus 5.6", "3");
    await balanced();
    t.assert.equal((await popup.innerText()).replace(/\s+/g, " "), "Claude Sonnet 5.6 $$$ Balanced Smart");
    const [panel, pill] = [await popup.boundingBox(), await tier("Balanced").boundingBox()];
    t.assert.ok(Math.abs(panel.x + panel.width - pill.x - pill.width) <= 1, "the picker ends where the pill ends");
    await t.screenshot(page, "composer-slider-balanced", { caption: "A slider with two stops, and the model behind the current one." });

    // Drag to Smart, click the left end of the track, then use the keyboard.
    const { x, y, width, height } = await track.boundingBox();
    await page.mouse.move(x + 8, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width - 8, y + height / 2, { steps: 8 });
    await page.mouse.up();
    await smartest();
    await t.screenshot(page, "composer-slider-smart", { caption: "The slider on Smart shows the deep model and its higher price." });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await t.screenshot(page, "composer-slider-dark", { caption: "The slider in the dark theme." });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await track.click({ position: { x: 4, y: height / 2 } });
    await balanced();

    // Escape keeps the stop and gives the focus back.
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    t.assert.equal(await tier("Balanced").evaluate(element => element === document.activeElement), true);
    await page.keyboard.press("Enter");
    await popup.locator("input[type=range]:focus").waitFor({ state: "attached" });
    await page.keyboard.press("ArrowRight");
    await smartest();
    await input.click();
    await popup.waitFor({ state: "hidden" });
    await tier("Smart").waitFor();
    await page.keyboard.type("Compare the two offers #e2e smart");
    await t.screenshot(page, "composer-smart", { caption: "Smart stands out until the message is sent." });
    const smart = await sent(() => page.keyboard.press("Enter"));
    t.assert.deepEqual([smart.metadata, smart.parts], [{ modelTier: "smart" }, [{ type: "text", text: "Compare the two offers #e2e smart" }]]);
    await tier("Balanced").waitFor();
    t.assert.equal(await modelOf("smart"), OPUS);
    await replies.filter({ hasText: "Received smart" }).waitFor({ timeout: 60_000 });
    await page.locator(".is-user").getByText("Compare the two offers #e2e smart", { exact: true }).waitFor();
    const selections = () => t.posthog.events.filter(e => e.event === "waka_model_command" && e.properties.org_id === team.id && e.properties.stage === "selected");
    await t.waitFor(() => selections().length >= 2, { message: "the choices in product analytics" });
    t.assert.deepEqual(selections().map(e => e.properties.command), ["deep", "deep"], "one per drag and one per key press");

    await input.fill("#e2e plain");
    t.assert.equal((await sent(() => input.press("Enter"))).metadata, undefined);
    t.assert.equal(await modelOf("plain"), SONNET);
    await replies.filter({ hasText: "Received plain" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(page.errors, []);
  }), { timeout: 240_000 });

test("a refused or queued message keeps the model picked for it, and the picker fits a phone", t => composer(t,
  async ({ user, page, popup, picker, tier, input, replies, release, modelOf, upgrade, openChat, pickSmart, sent }) => {
    await upgrade();
    await openChat(page);
    await picker.waitFor();

    // A message the server refuses comes back with its choice.
    const refuse = route => route.request().method() === "POST" ? route.fulfill({ status: 400, json: { error: "refused" } }) : route.fallback();
    await page.route("**/eve/v1/web", refuse);
    await pickSmart();
    await input.fill("#e2e again");
    await input.press("Enter");
    await t.waitFor(async () => await input.inputValue() === "#e2e again", { message: "the refused text in the message box" });
    await tier("Smart").waitFor();
    await page.unroute("**/eve/v1/web", refuse);
    t.assert.deepEqual((await sent(() => input.press("Enter"))).metadata, { modelTier: "smart" });
    t.assert.equal(await modelOf("again"), OPUS);
    await replies.filter({ hasText: "Received again" }).waitFor({ timeout: 60_000 });

    // A queued message keeps the choice, also when it goes back to the box.
    await input.fill("#e2e slow");
    await input.press("Enter");
    await modelOf("slow");
    // A steered message joins the running reply, so the picker says that the choice needs Queue.
    const joins = popup.getByText("Joins the current reply on its model. Switch to Queue to use Smart.");
    await picker.click();
    await joins.waitFor();
    await t.screenshot(page, "composer-slider-steer", { caption: "While Steer is on, the picker says that a message joins the current reply." });
    await page.getByRole("button", { name: "Queue", exact: true }).click();
    await popup.waitFor({ state: "hidden" });
    await picker.click();
    await popup.getByText("Claude Sonnet 5.6", { exact: true }).waitFor();
    t.assert.equal(await joins.count(), 0);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    await pickSmart();
    await input.fill("#e2e queued");
    await input.press("Enter");
    const queue = page.getByRole("region", { name: "Queued messages" });
    await queue.getByText("#e2e queued").waitFor();
    await tier("Balanced").waitFor();
    await queue.getByRole("button", { name: "Edit" }).click();
    await tier("Smart").waitFor();
    t.assert.equal(await input.inputValue(), "#e2e queued");
    await input.press("Enter");
    await queue.getByText("#e2e queued").waitFor();
    t.assert.deepEqual((await sent(async () => release())).metadata, { modelTier: "smart" });
    t.assert.equal(await modelOf("queued"), OPUS);
    await replies.filter({ hasText: "Received queued" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(page.errors, []);

    // On a phone the text has a line of its own above the controls, and nothing is wider than the screen.
    const phone = await t.page(user, { viewport: { width: 375, height: 812 }, touch: true });
    await openChat(phone);
    const button = phone.getByRole("button", { name: "Reply model: Balanced" });
    await button.waitFor();
    const box = phone.locator("textarea[name=message]");
    const [text, control] = [await box.boundingBox(), await button.boundingBox()];
    t.assert.ok(text.y + text.height <= control.y, "the text stands above the controls");
    t.assert.ok(text.width > 280, `the text field is ${text.width}px wide`);
    const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    t.assert.ok(await fits());
    await button.tap();
    const panel = phone.getByRole("dialog", { name: "Reply model" });
    const track = panel.locator("[data-slot=model-slider]");
    const { x, y, width, height } = await track.boundingBox();
    const area = await panel.boundingBox();
    t.assert.ok(area.x >= 0 && area.x + area.width <= 375 && area.y >= 0, "the picker is on the screen");
    t.assert.ok(await fits());
    await t.screenshot(phone, "composer-phone-slider", { caption: "The same slider on a phone.", fullPage: false });
    await phone.touchscreen.tap(x + width - 10, y + height / 2);
    await phone.locator("[data-tier=smart]").waitFor();
    t.assert.ok(await fits());
    await t.screenshot(phone, "composer-phone-slider-smart", { caption: "Smart, picked with a tap on the track.", fullPage: false });
    await phone.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await t.screenshot(phone, "composer-phone-smart", { caption: "Smart on a phone.", fullPage: false });
    t.assert.deepEqual(phone.errors, []);
  }), { timeout: 240_000 });
