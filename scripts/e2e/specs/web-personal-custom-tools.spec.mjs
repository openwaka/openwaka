// A member's own REST APIs and MCP servers: who can add them, who sees them, and what is left of them while an admin has them turned off.
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("web: a member adds private custom integrations, and an admin pauses and resumes them", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const enabled = (page) => page.getByRole("switch", { name: "Enabled" });
  const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const path = (kind, id = "") => `/api/orgs/${team.id}/${kind}${id && `/${id}`}`;

  // The member can only add their own, and the form says so before anything is typed.
  const own = await t.page(member, { viewport: { width: 1280, height: 900 } });
  const form = own.getByRole("dialog");
  await own.goto("/connector?tab=mcp");
  await button(own, "Add custom").click({ timeout: 60_000 });
  await own.getByRole("menuitem", { name: "MCP server" }).click();
  await form.getByText("Only you can see this integration.", { exact: false }).waitFor();
  t.assert.equal(await form.getByLabel("Scope").count(), 0);
  await own.keyboard.press("Escape");
  await form.waitFor({ state: "hidden" });
  await button(own, "Add custom").click();
  await own.getByRole("menuitem", { name: "API", exact: true }).click();
  await form.getByText("Only you can see this integration.", { exact: false }).waitFor();
  await form.getByLabel("Name", { exact: true }).fill("My orders");
  await form.getByLabel("Base URL").fill("https://example.com/orders/v1");
  await form.getByLabel("API token").fill(randomUUID());
  await t.screenshot(own, "member-add", { caption: "A member adds an API for themselves. The form says that nobody else can use it." });
  await button(form, "Save").click();
  await own.waitForURL("**/connector/api/*", { timeout: 45_000 });
  await own.getByRole("heading", { name: "My orders" }).getByText("Only me").waitFor();
  const apiPath = new URL(own.url()).pathname;
  const { server } = await t.api(member, path("mcp-servers"), {
    method: "POST", body: { name: "My stock", url: t.mcp.url, auth: { type: "bearer", token: "e2e-mcp-token" }, scope: "personal" },
  });
  await t.api(admin, path("mcp-servers"), { method: "POST", body: { name: "Team desk", url: t.mcp.url, auth: { type: "bearer", token: "e2e-mcp-token" } } });

  // The admin sees the team's and not the member's, whether in the list or at its address, and chooses who a new one is for.
  const boss = await t.page(admin, { viewport: { width: 1280, height: 900 } });
  await boss.goto("/connector?tab=mcp");
  await boss.getByRole("link", { name: /Team desk/ }).waitFor({ timeout: 60_000 });
  t.assert.equal(await boss.getByText(/My orders|My stock/).count(), 0);
  await button(boss, "Add custom").click();
  await boss.getByRole("menuitem", { name: "MCP server" }).click();
  await boss.getByRole("dialog").locator("#mcp-scope").click();
  await boss.getByRole("option", { name: "Only me" }).waitFor();
  t.assert.deepEqual(await boss.getByRole("option").allTextContents(), ["Team", "Only me"]);
  await boss.getByRole("option", { name: "Only me" }).click();
  await boss.getByRole("dialog").getByText("Visible only to you.", { exact: false }).waitFor();
  await t.screenshot(boss, "admin-scope", { caption: "An admin chooses whether a new server is for the team or only for themselves." });
  await boss.keyboard.press("Escape");
  await boss.goto(apiPath);
  await boss.getByRole("alert").getByRole("button", { name: "Retry" }).waitFor();
  t.assert.equal(await boss.getByText("My orders").count(), 0);

  // The member's list keeps the two apart, and the team's server is theirs to read only.
  await own.goto("/connector?tab=mcp");
  const mine = own.getByRole("region", { name: "My custom integrations (Only me)" });
  await mine.getByRole("link", { name: /My orders/ }).waitFor();
  await mine.getByRole("link", { name: /My stock/ }).waitFor();
  await own.getByRole("region", { name: "Team custom integrations" }).getByRole("link", { name: /Team desk/ }).click();
  await own.getByText("This server belongs to the team. Only an admin can change it.").waitFor();
  t.assert.equal(await button(own, "Edit").count(), 0);
  t.assert.ok(await button(own, "Delete").isDisabled());

  // Turned off for the team: nothing is lost, and nothing but deleting is left to do.
  await boss.goto("/members");
  await boss.getByRole("tab", { name: "Settings" }).click({ timeout: 60_000 });
  const allowed = boss.getByRole("switch", { name: "Members can add personal MCP servers and REST APIs" });
  await allowed.click();
  await t.waitFor(async () => (await t.query('SELECT "allowMemberCustomTools" AS on FROM organization WHERE id = $1', [team.id]))[0].on === false);
  await t.screenshot(boss, "admin-setting", { caption: "Admins turn members' own integrations on and off with the other member settings." });

  await own.goto("/connector?tab=mcp");
  await mine.getByRole("link", { name: /My orders/ }).getByText("Paused by admin").waitFor();
  await mine.getByRole("link", { name: /My stock/ }).getByText("Paused by admin").waitFor();
  t.assert.equal(await button(own, "Add custom").count(), 0);
  await t.screenshot(own, "member-paused-list", { caption: "The member still sees both of their integrations, marked as paused. They cannot add another." });
  let tested = 0;
  own.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/mcp-servers/test")) tested += 1; });
  await mine.getByRole("link", { name: /My stock/ }).click();
  await own.getByText("A team admin paused personal custom integrations.", { exact: false }).waitFor();
  await enabled(own).waitFor();
  t.assert.ok(await enabled(own).isDisabled());
  t.assert.ok(await button(own, "Test again").isDisabled());
  t.assert.equal(await button(own, "Edit").count(), 0);
  t.assert.ok(await button(own, "Delete").isEnabled());
  t.assert.equal(tested, 0, "a paused server is not tested");
  await own.getByRole("main").getByRole("group", { name: "lookup_order", exact: true }).waitFor({ timeout: 30_000 });
  await t.screenshot(own, "member-paused-server", { caption: "A paused server says why it does not work. Only deleting it is left." });
  for (const [kind, id] of [["mcp-servers", server.id], ["custom-apis", apiPath.split("/").pop()]]) {
    const answer = await t.request(path(kind, id), { method: "PATCH", cookie: member.cookie, body: { enabled: false } });
    t.assert.equal(answer.status, 403);
  }

  const phone = await t.page(member, { viewport: { width: 390, height: 844 } });
  await phone.goto(apiPath);
  await phone.getByText("A team admin paused personal custom integrations.", { exact: false }).waitFor({ timeout: 60_000 });
  await phone.getByRole("group", { name: "GET", exact: true }).waitFor();
  t.assert.ok(await phone.getByRole("group", { name: "GET", exact: true }).getByRole("button", { name: "Off" }).isDisabled());
  t.assert.ok(await fits(phone));
  await phone.evaluate(() => document.documentElement.classList.add("dark"));
  await t.screenshot(phone, "member-paused-phone", { caption: "The paused API on a phone, in dark mode." });
  await phone.getByRole("tab", { name: "Settings" }).click();
  t.assert.ok(await enabled(phone).isDisabled());
  t.assert.equal(await button(phone, "Edit API").count(), 0);

  // Turned on again, the API works as it was left. The member then deletes the server, which asks first.
  await allowed.click();
  await t.waitFor(async () => (await t.query('SELECT "allowMemberCustomTools" AS on FROM organization WHERE id = $1', [team.id]))[0].on === true);
  await phone.reload();
  await phone.getByRole("tab", { name: "Settings" }).click();
  await button(phone, "Edit API").waitFor();
  t.assert.ok(await enabled(phone).isEnabled());
  t.assert.equal(await phone.getByText("Paused by admin").count(), 0);
  await own.reload();
  await button(own, "Edit").waitFor();
  await button(own, "Delete").click();
  await own.getByText("Setall will no longer be able to use this server.").waitFor();
  await button(own, "Delete").click();
  await own.waitForURL("**/connector?tab=mcp");
  t.assert.deepEqual((await t.query('SELECT name FROM mcp_server WHERE "organizationId" = $1', [team.id])).map((row) => row.name), ["Team desk"]);
  for (const screen of [own, phone]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 240_000 });
