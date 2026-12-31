// Connecting a service from chat stops at a page where the member names the new account, or uses one that already works.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => sse({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
const reply = (id, text) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: text }) + sse({ type: "text-end", id }) + finish(false);
const toolCall = (id, input) => sse({ type: "tool-call", toolCallId: id, toolName: "integration_connect", input: JSON.stringify({ action: "connect", source: "oomol", ...input }) }) + finish(true);

function lastUserText(prompt) {
  const content = prompt.filter((message) => message.role === "user").at(-1)?.content;
  return Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(content ?? "");
}

function toolResult(prompt, toolCallId) {
  const part = prompt.filter((message) => message.role === "tool").flatMap((message) => message.content).find((item) => item.toolCallId === toolCallId);
  return part ? JSON.stringify(part.output ?? part) : null;
}

test("web: connecting from chat lets the member name the account, add another, or use one that already works", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Mia Silva");
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return void res.writeHead(404).end();
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = lastUserText(prompt);
    res.setHeader("content-type", "text/event-stream");
    const id = said.includes("Connect my GitHub") ? "connect-first" : said.includes("Connect another GitHub") ? "connect-second"
      : said.includes("Add one more GitHub") ? "connect-third" : said.includes("Set up GitHub here") ? "connect-choice"
      : said.includes("Connect a team GitHub") ? "connect-team" : said.includes("Connect my OneDrive") ? "connect-drive" : null;
    const share = said.includes("Share my inbox with Ravi") ? { sharing: "share", teammates: ["Ravi Patel"] } : said.includes("Share my inbox with everyone") ? { sharing: "share_team" } : null;
    if (share) {
      if (toolResult(prompt, share.sharing)) return void res.end(reply(`${share.sharing}-done`, `Left as it was: ${share.sharing}`));
      return void res.end(sse({ type: "tool-call", toolCallId: share.sharing, toolName: "integration_manage",
        input: JSON.stringify({ action: "share_account", source: "oomol", service: "gmail", account: "My inbox", language: "en", ...share }) }) + finish(true));
    }
    if (!id) return void res.end(reply("intro", "Hi, I'm Setall."));
    const result = toolResult(prompt, id);
    if (!result) return void res.end(toolCall(id, { service: id === "connect-drive" ? "one_drive" : "e2e_github", language: "en", ...(["connect-second", "connect-third", "connect-team"].includes(id) ? { another: true } : {}), ...(id === "connect-choice" ? {} : { scope: id === "connect-team" ? "team" : "personal" }) }));
    res.end(reply(`${id}-done`, `Done ${id}: ${/"account":"([^"]+)"/.exec(result)?.[1] ?? result}`));
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-chat-connector-account", {
      ...stackEnv,
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${fake.address().port}`,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      WAKA_CONNECTOR_OAUTH_APPS: JSON.stringify({ one_drive: { clientId: "e2e-microsoft-app", clientSecret: "e2e-microsoft-value" } }),
      AISA_API_KEY: "",
    }, { cleanEnv: true });
    const connections = () => t.query(`SELECT "accountLabel", status FROM connection WHERE "organizationId" = $1 ORDER BY "createdAt"`, [team.id]);

    let starts = 0;
    let signInOpens = Promise.resolve(); // Holds back the sign-in, which takes a moment to start in production too.
    const routeSignIn = (page) =>
      // The service's approval page: the browser is already signed in there, so it returns at once. Playwright does not
      // route redirect hops, so the hop to the service is rewritten on the form's own response.
      page.context().route("**/api/connect/start", async (route) => {
        starts += 1;
        const response = await route.fetch({ maxRedirects: 0 });
        await signInOpens;
        const headers = response.headers();
        const location = headers.location.replace("https://oauth.example.test/", `${t.connector.origin}/oauth/`);
        await route.fulfill({ response, headers: { ...headers, location } });
      });
    const chat = async (user) => {
      const page = await t.page(user);
      await routeSignIn(page);
      await page.goto(web.url + "/chat");
      const replies = page.locator(".is-assistant");
      await replies.filter({ hasText: "Hi, I'm Setall." }).waitFor({ timeout: 90_000 });
      const ask = async (text, beforeOpen) => {
        const input = page.getByRole("textbox", { name: "Message Setall" });
        await input.fill(text);
        await input.press("Enter");
        const card = page.locator('[data-slot="chat-sign-in-card"][data-state="open"]');
        await card.waitFor({ timeout: 60_000 });
        await beforeOpen?.();
        // The conversation slides down to the card. Pressing a target that moves makes Playwright scroll by itself, which the
        // page takes for a member who scrolls up to read, and it stops following.
        const link = card.getByRole("link");
        let place;
        await waitFor(async () => {
          const before = place;
          place = await link.boundingBox();
          return before?.y === place.y;
        }, { timeout: 5_000, interval: 200, message: "the conversation to stop at the card" });
        t.assert.ok(place.y + place.height < (await input.boundingBox()).y, "the whole button is in view without scrolling");
        const opened = page.context().waitForEvent("page");
        await link.click();
        return opened;
      };
      return { page, replies, ask };
    };
    const { page, replies, ask } = await chat(member);

    // Signed in as the person the link is for, the page still stops: nothing starts until they continue.
    // Its scripts have not arrived yet: the buttons already work, so they must be safe to press twice.
    const scripts = Promise.withResolvers();
    const heldScripts = /\/_next\/static\/.*\.js/;
    const first = await ask("Connect my GitHub", () => page.context().route(heldScripts, async (route) => {
      await scripts.promise;
      await route.continue().catch(() => {}); // The page may have moved on.
    }));
    const name = first.getByLabel("Account name");
    await name.waitFor({ timeout: 30_000 });
    t.assert.equal(new URL(first.url()).pathname.startsWith("/connect/"), true);
    t.assert.equal(await name.inputValue(), "Mia Silva's E2E GitHub");
    t.assert.equal(await first.getByRole("radio").count(), 0, "nothing to pick once the person said it is their own");
    t.assert.deepEqual(await connections(), []);
    await first.getByText("Team · Northwind", { exact: true }).waitFor();
    const switched = await t.page(admin);
    await switched.goto(first.url());
    await switched.getByText("Team · Northwind", { exact: true }).waitFor();
    await switched.getByRole("button", { name: "Sign in with another account" }).waitFor();
    t.assert.equal(await switched.getByLabel("Account name").count(), 0);
    t.assert.deepEqual(await connections(), []);
    await t.screenshot(switched, "connect-switch", { caption: "The team and intended person stay visible. A different login can only switch accounts." });
    await switched.close();
    await t.screenshot(first, "connect-name-account", { caption: "The chat link stops here: the member names the account before signing in." });
    await name.fill("Work GitHub");
    // The link works once: an impatient second click must not replace the sign-in with "Link expired".
    const pressTwice = async (tab) => {
      const opens = Promise.withResolvers();
      signInOpens = opens.promise;
      starts = 0;
      const button = await tab.getByRole("button", { name: "Continue to E2E GitHub" }).boundingBox();
      const [x, y] = [button.x + button.width / 2, button.y + button.height / 2];
      await tab.mouse.click(x, y);
      await tab.waitForTimeout(400);
      await tab.mouse.click(x, y);
      await tab.waitForTimeout(400);
      opens.resolve();
    };
    await pressTwice(first);
    scripts.resolve();
    await first.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    t.assert.equal(starts, 1, "a second click submits nothing");
    t.assert.equal(new URL(first.url()).searchParams.get("state"), "connected");
    await page.context().unroute(heldScripts);
    await first.close();
    await replies.filter({ hasText: "Done connect-first: Work GitHub" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await connections(), [{ accountLabel: "Work GitHub", status: "active" }]);
    await page.reload();
    await page.locator('[data-slot="chat-sign-in-card"][data-state="connected"]').getByText("Work GitHub", { exact: false }).waitFor();
    await replies.filter({ hasText: "Done connect-first: Work GitHub" }).waitFor();
    t.assert.equal(await page.locator('[data-slot="chat-sign-in-card"][data-state="open"]').count(), 0);

    // Asked to add another: the page asks for the new account's name, and the one that works is a second choice below.
    const second = await ask("Connect another GitHub");
    await second.getByRole("heading", { name: "Connect another E2E GitHub account" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await second.getByLabel("Account name").inputValue(), "Mia Silva's E2E GitHub");
    await t.screenshot(second, "connect-another-account", { caption: "Adding another account starts with its name. The account that already works can still be used instead." });
    await second.getByLabel("Account name").fill("Work GitHub");
    await second.getByRole("button", { name: "Continue to E2E GitHub" }).click();
    await second.getByRole("alert").filter({ hasText: "Work GitHub" }).waitFor({ timeout: 30_000 });
    await t.screenshot(second, "connect-name-taken", { caption: "A name already in use comes back to the field, and nothing was started." });
    // Playwright cannot look at a page that is being left, so this press stays on it.
    await second.evaluate(() => window.addEventListener("submit", (event) => event.preventDefault(), { once: true }));
    await second.getByRole("button", { name: "Continue to E2E GitHub" }).click();
    const opening = second.getByRole("button", { name: "Opening E2E GitHub…" });
    await opening.waitFor({ timeout: 30_000 });
    t.assert.equal(await opening.isDisabled(), true);
    t.assert.equal(await second.getByRole("button", { name: 'Use "Work GitHub"' }).isDisabled(), true);
    await t.screenshot(second, "connect-opening", { caption: "After one press, every button that starts a sign-in is disabled while the service opens." });
    await second.reload();
    await second.getByLabel("Account name").fill("Side GitHub");
    await pressTwice(second);
    await second.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    t.assert.equal(starts, 1, "a second click submits nothing");
    await second.close();
    await replies.filter({ hasText: "Done connect-second: Side GitHub" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual((await connections()).map((row) => row.accountLabel), ["Work GitHub", "Side GitHub"]);

    // Using one that already works connects nothing new.
    const third = await ask("Add one more GitHub");
    await third.getByRole("button", { name: 'Use "Work GitHub"' }).click();
    await third.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    await replies.filter({ hasText: "Done connect-third: Work GitHub" }).waitFor({ timeout: 60_000 });
    t.assert.equal((await connections()).length, 2);

    // Microsoft can stop the member on its own page, so the way to an administrator is shown before they go there.
    const drive = await ask("Connect my OneDrive");
    await drive.getByRole("button", { name: "Copy approval link" }).waitFor({ timeout: 30_000 });
    t.assert.equal((await drive.content()).includes("e2e-microsoft-value"), false);
    await t.screenshot(drive, "connect-microsoft-approval", { caption: "For a Microsoft service, the page also has the approval link for the organization's Microsoft administrator." });
    await drive.close();
    t.assert.deepEqual(page.errors, []);

    // A member who did not say who it is for picks that on the same page, with the prefilled name following the choice.
    const peer = await t.member(admin, team, "Ravi Patel");
    const other = await chat(peer);
    const fourth = await other.ask("Set up GitHub here");
    await fourth.getByLabel("Account name").waitFor({ timeout: 30_000 });
    t.assert.equal(await fourth.getByRole("radio", { name: "Only me" }).isChecked(), true);
    await fourth.getByRole("radio", { name: "Whole team" }).check();
    await fourth.waitForFunction(() => document.querySelector("#connect-account-name")?.value === "Team E2E GitHub", null, { timeout: 30_000 });
    await fourth.getByText("Through Setall, teammates can see everything in this account.", { exact: true }).waitFor();
    await t.screenshot(fourth, "connect-member-choice", { caption: "A member picks who can use the account next to its name. Everything is prefilled." });
    await fourth.getByRole("button", { name: "Continue to E2E GitHub" }).click();
    await fourth.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    await other.replies.filter({ hasText: "Done connect-choice: Team E2E GitHub" }).waitFor({ timeout: 60_000 });
    // The finished card shows what was picked on the page, not the scope the chat started from.
    await other.page.locator('[data-slot="chat-sign-in-card"][data-state="connected"]').getByText("Team E2E GitHub · Team account").waitFor({ timeout: 30_000 });
    const [shared] = await t.query(`SELECT "ownerMemberId", "connectedByUserId" FROM connection WHERE "organizationId" = $1 AND "accountLabel" = 'Team E2E GitHub'`, [team.id]);
    t.assert.deepEqual(shared, { ownerMemberId: null, connectedByUserId: peer.userId });

    // Sharing a mailbox from chat: both cards say that teammates can also see codes and password resets.
    await t.query(
      `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
        "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
       SELECT $1, $2, 'gmail', 'My inbox', 'active', $3, 'ca_inbox', 'proj-e2e', 'pc_gmail', id, id, now() FROM member WHERE "organizationId" = $2 AND "userId" = $3`,
      [randomUUID(), team.id, member.userId]);
    for (const [request, sharing, name] of [["Share my inbox with Ravi", "share", "share-card-teammate"], ["Share my inbox with everyone", "share_team", "share-card-team"]]) {
      const input = page.getByRole("textbox", { name: "Message Setall" });
      await input.fill(request);
      await input.press("Enter");
      const deny = replies.getByRole("button", { name: "Deny", exact: true });
      await deny.waitFor({ timeout: 60_000 });
      await replies.last().getByText("Through Setall, teammates can see everything in this account, including emails with sign-in codes and password resets.").waitFor();
      await deny.scrollIntoViewIfNeeded();
      await t.screenshot(page, name, { caption: "The approval card for sharing a mailbox from chat says what teammates can see.", fullPage: false });
      await deny.click();
      await replies.filter({ hasText: `Left as it was: ${sharing}` }).waitFor({ timeout: 60_000 });
    }
    t.assert.deepEqual(await t.query(`SELECT 1 FROM connection_member_access WHERE "organizationId" = $1`, [team.id]), []);

    // Signing in to Waka first submits forms too, without leaving the page: the button must still work afterwards.
    const signedIn = await other.ask("Connect a team GitHub");
    const signedOut = await t.page(null);
    await routeSignIn(signedOut);
    await signedOut.goto(signedIn.url());
    await signedIn.close();
    await signedOut.getByRole("link", { name: "Sign in to Setall" }).click();
    const sentAt = t.mailCursor();
    await signedOut.getByLabel("Work email").fill(peer.email);
    await signedOut.getByRole("button", { name: "Continue with email", exact: true }).click();
    await signedOut.getByLabel("Code").fill(await t.latestSignInCode(peer.email, { after: sentAt }));
    await signedOut.getByLabel("Account name").waitFor({ timeout: 60_000 });
    await signedOut.waitForTimeout(500); // A button that was going to be stuck is by now.
    await signedOut.getByLabel("Account name").fill("Shared GitHub");
    await signedOut.getByRole("button", { name: "Continue to E2E GitHub" }).click({ timeout: 10_000 });
    await signedOut.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    await other.replies.filter({ hasText: "Done connect-team: Shared GitHub" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(signedOut.errors, []);
    t.assert.deepEqual(other.page.errors, []);
    await Promise.all([page, other.page, third, fourth, signedOut].map(tab => tab.close()));
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 240_000 });
