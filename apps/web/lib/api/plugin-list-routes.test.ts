import { db, LocalDirBlobStore, requireRow, tables } from "@waka/db";
import { eq, inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it, type TestContext } from "node:test";

import { GET as removalRoute } from "../../app/api/orgs/[orgId]/plugins/[installationId]/removal/route";
import { GET as catalogRoute } from "../../app/api/orgs/[orgId]/plugins/catalog/route";
import { POST as previewRoute } from "../../app/api/orgs/[orgId]/plugins/preview/route";
import { POST as requestRoute } from "../../app/api/orgs/[orgId]/plugins/request/route";
import { DELETE as removeRoute, POST as installRoute } from "../../app/api/orgs/[orgId]/plugins/route";
import { POST as checkRoute, PUT as applyRoute } from "../../app/api/orgs/[orgId]/plugins/updates/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { listedPlugins } from "../plugin-list";
import { addMcpServer, editMcpServer } from "./mcp-servers";
import { pluginServiceDetails } from "./plugin-service-status";
import { installedPlugins, type Installed } from "./plugin-store";

/** Installing from our list, against the real routes and store. GitHub only answers for the commits a test serves. */

const orgId = randomUUID(), offOrgId = randomUUID(), otherOrgId = randomUUID();
const admin = randomUUID(), member = randomUUID(), offAdmin = randomUUID(), stranger = randomUUID();
const people = [admin, member, offAdmin, stranger];
const env = ["WAKA_LOCAL_BLOB_DIR", "S3_BUCKET_NAME", "WAKA_S3_BUCKET_NAME", "WAKA_FLAG_PLUGIN_PREVIEW", "RESEND_API_KEY", "RESEND_EMAIL_DOMAIN", "BETTER_AUTH_URL"] as const;
const saved = Object.fromEntries(env.map(key => [key, process.env[key]]));
const entry = listedPlugins.find(plugin => plugin.id === "marketing")!;
const other = listedPlugins.find(plugin => plugin.id === "canva")!;
const reviewed = entry.commit;
const api = "https://api.github.com/repos/" + entry.repository;
let dir = "";
let blobs: LocalDirBlobStore;

type Files = Record<string, string>;
const files = (body: string, version = "1.0"): Files => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name: entry.packageName, version }),
  "skills/plan/SKILL.md": "---\nname: plan\ndescription: Plan a campaign\n---\n\n" + body + "\n",
});

/** Serve these commits of the entry's folder. Anything else, such as a branch, is an error and stays in `unexpected`. */
function github(t: TestContext, commits: Record<string, Files>) {
  const calls: string[] = [], unexpected: string[] = [];
  const state = { calls, unexpected, commits, failure: undefined as Response | undefined };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    if (state.failure) return state.failure.clone();
    for (const [commit, tree] of Object.entries(state.commits)) {
      if (url === api + "/git/trees/" + encodeURIComponent(commit + ":" + entry.directory) + "?recursive=1") {
        return Response.json({ tree: Object.entries(tree).map(([path, text]) => ({ path, size: Buffer.byteLength(text), type: "blob", mode: "100644",
          sha: createHash("sha1").update("blob " + Buffer.byteLength(text) + "\0" + text).digest("hex") })) });
      }
      const raw = "https://raw.githubusercontent.com/" + entry.repository + "/" + commit + "/" + entry.directory + "/";
      if (url.startsWith(raw)) return new Response(tree[url.slice(raw.length)]);
    }
    unexpected.push(url);
    return new Response(null, { status: 404 });
  });
  return state;
}

const as = (user: string | null) => setSessionResolverForTests(async () => user);
const ctx = (id: string = orgId) => ({ params: Promise.resolve({ orgId: id }) });
function send(method: string, fields: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new Request("http://localhost/api", { method, body: form });
}
const preview = (fields: Record<string, string> = { listed: entry.id }, id?: string) => previewRoute(send("POST", fields), ctx(id));
const install = (fields: Record<string, string>, id?: string) => installRoute(send("POST", { listed: entry.id, directory: "", ...fields }), ctx(id));
const check = (id: string) => checkRoute(send("POST", { id, details: "1" }), ctx());
const apply = (id: string, review: string) => applyRoute(send("PUT", { id, review }), ctx());
const ask = (id: string, team?: string) => requestRoute(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ id }) }), ctx(team));
const listing = async (id?: string) => (await (await catalogRoute(new Request("http://localhost/api"), ctx(id))).json()).plugins;
const stored = () => installedPlugins(blobs.objects(), orgId);
async function installed() {
  as(admin);
  const { plugins: [plugin] } = await (await preview()).json();
  const response = await install({ fingerprint: plugin.fingerprint });
  assert.equal(response.status, 201);
  return (await response.json()).plugin as Installed;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "waka-plugin-list-"));
  delete process.env.S3_BUCKET_NAME;
  delete process.env.WAKA_S3_BUCKET_NAME;
  Object.assign(process.env, { WAKA_LOCAL_BLOB_DIR: dir, WAKA_FLAG_PLUGIN_PREVIEW: orgId, BETTER_AUTH_URL: "https://waka.example" });
  blobs = new LocalDirBlobStore(dir);
  for (const id of people) await db.insert(tables.user).values({ id, name: id === admin ? "Bea" : id === member ? "Ana" : "Sam", email: id + "@example.com", emailVerified: true });
  for (const id of [orgId, offOrgId, otherOrgId]) await db.insert(tables.organization).values({ id, name: "Tea", slug: "p-" + id.slice(0, 8) });
  for (const [organizationId, userId, role] of [[orgId, admin, "admin"], [orgId, member, "member"], [offOrgId, offAdmin, "admin"], [otherOrgId, stranger, "admin"]]) {
    await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role });
  }
});
beforeEach(async () => {
  entry.commit = reviewed;
  as(admin);
  for (const plugin of await stored()) {
    await removeRoute(new Request("http://localhost/api", { method: "DELETE", body: JSON.stringify({ id: plugin.id }) }), ctx());
  }
});
after(async () => {
  entry.commit = reviewed;
  setSessionResolverForTests();
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, offOrgId, otherOrgId]));
  await db.delete(tables.user).where(inArray(tables.user.id, people));
  for (const key of env) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  await rm(dir, { recursive: true, force: true });
});

it("shows the bound service, handles older installs and identifies the plugin on a team name conflict", async t => {
  const endpoint = "https://catalog.example.org/tools";
  const actor = { organizationId: orgId, userId: admin };
  const server = await addMcpServer(actor, { name: "Stock", url: endpoint });
  assert.ok(server.ok);
  github(t, { [reviewed]: { ...files("Orders."), ".mcp.json": JSON.stringify({ Stock: { type: "http", url: endpoint } }) } });
  const item = await installed();
  const expected = { name: "Stock", domain: "catalog.example.org", status: "off" };
  const detail = async () => (await listing())[0].connections[0];
  const { management, ...details } = await detail();
  assert.deepEqual(details, { ...expected, teamName: "Stock 2" });
  const savedService = await db.query.mcpServer.findFirst({ where: { organizationId: orgId, pluginInstallationId: item.id } });
  assert.ok(savedService);
  assert.equal(management.id, savedService.id);
  assert.equal(management.version, savedService.updatedAt.getTime());
  assert.equal(management.enabled, false);
  const collision = { ok: false, status: 409, error: "name_taken", pluginName: item.displayName || item.name };
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "";
  try {
    assert.deepEqual(await addMcpServer(actor, { name: "Stock 2", url: endpoint }), { ok: false, status: 409, error: "name_taken" });
  } finally {
    process.env.WAKA_FLAG_PLUGIN_PREVIEW = orgId;
  }
  assert.deepEqual(await addMcpServer(actor, { name: "Stock 2", url: endpoint }), collision);
  assert.deepEqual(await editMcpServer(actor, server.server.id, { name: "Stock 2" }), collision);
  as(member);
  assert.deepEqual(await detail(), expected);
  const service = tables.mcpServer;
  const bound = eq(service.pluginInstallationId, item.id);
  await db.update(service).set({ enabled: true }).where(bound);
  assert.deepEqual(await detail(), { ...expected, status: "enabled" });
  const status = await pluginServiceDetails(orgId, [item], false);
  assert.deepEqual(status({ ...item, servicesPending: true }), [{ ...expected, status: "pending" }]);
  assert.deepEqual(status({ ...item, enabled: false }), [{ ...expected, status: "paused" }]);
  await db.update(service).set({ oauthCiphertext: "unreadable-test-value" }).where(bound);
  assert.deepEqual(await detail(), { ...expected, status: "signIn" });
  await db.delete(service).where(bound);
  assert.deepEqual(await detail(), { ...expected, status: "missing" });
  as(admin);
  const retry = await removalRoute(new Request("http://localhost/api"), { params: Promise.resolve({ orgId, installationId: item.id }) });
  assert.deepEqual((await retry.json()).services, []);
  await db.delete(service).where(eq(service.id, server.server.id));
});

it("previews only installed connections and explicit references in readable unfinished work, then uninstalls just that package", async t => {
  const endpoint = "https://report.example.org/tools";
  github(t, { [reviewed]: { ...files("Reports."), ".mcp.json": JSON.stringify({ Reports: { type: "http", url: endpoint } }) } });
  const separate = await addMcpServer({ organizationId: orgId, userId: admin }, { name: "Reports", url: endpoint });
  assert.ok(separate.ok);
  const plugin = await installed();
  const removal = (team = orgId) => removalRoute(new Request("http://localhost/api"),
    { params: Promise.resolve({ orgId: team, installationId: plugin.id }) });
  as(member);
  assert.equal((await removal()).status, 403);
  as(offAdmin);
  assert.equal((await removal(offOrgId)).status, 404);
  as(admin);
  assert.deepEqual((await (await removal()).json()).tasks, []);

  const base = { organizationId: orgId, createdByUserId: admin, kind: "once", timeZone: "UTC", localStart: new Date(),
    visibility: "personal", instruction: "Use /plan, then send the private draft." };
  const [mine, shared] = await db.insert(tables.reminder).values([
    { ...base, title: "My report" },
    { ...base, title: "Weekly run", visibility: "org", createdByUserId: member, status: "paused",
      instruction: "使用 /" + plugin.name.replaceAll(".", "_") + "--plan。" },
    { ...base, title: "Hidden reminder", createdByUserId: member },
    { ...base, title: "Other team", organizationId: otherOrgId, createdByUserId: stranger, visibility: "org" },
    { ...base, title: "Finished", status: "completed" },
    { ...base, title: "Plan", instruction: "Explain planning with /else--plan and plan-more." },
  ]).returning();
  for (const creator of [admin, member]) {
    const account = requireRow(await db.query.member.findFirst({ where: { userId: creator, organizationId: orgId } }));
    const [chat] = await db.insert(tables.chat).values({ organizationId: orgId, platform: "web", chatType: "p2p",
      channelId: "web:" + account.id + ":goal-" + randomUUID(), threadRootId: account.id }).returning();
    await db.insert(tables.reminder).values({ ...base, chatId: chat.id, createdByUserId: creator,
      contextMode: "conversation", title: creator === admin ? "My goal" : "Hidden goal", capMicros: BigInt(10000) });
  }
  const response = await removal();
  assert.match(response.headers.get("cache-control")!, /no-store/);
  const result = await response.json();
  assert.deepEqual(result.services, [{ name: "Reports 2", domain: "report.example.org" }]);
  assert.deepEqual(result.skills, ["plan"]);
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.tasks.map((task: { title: string }) => task.title).sort(), ["My goal", "My report", "Weekly run"]);
  assert.doesNotMatch(JSON.stringify(result), /private draft|Hidden|Other team|\/tools/);
  const remove = (revision: string) => removeRoute(new Request("http://localhost/api", { method: "DELETE",
    body: JSON.stringify({ id: plugin.id, revision }) }), ctx());
  assert.equal((await remove(randomUUID())).status, 409);
  assert.equal((await remove(result.revision)).status, 200);
  assert.deepEqual((await db.query.mcpServer.findMany({ where: { organizationId: orgId, url: endpoint } })).map(row => row.id), [separate.server.id]);
  assert.deepEqual((await db.query.reminder.findMany({ where: { id: { in: [mine.id, shared.id] } } })).map(row => row.status).sort(), ["active", "paused"]);
  assert.equal((await removal()).status, 404);
});

describe("installing from the plugin list", () => {
  it("reads the listed skill at the reviewed commit and rejects a changed listing", async t => {
    const newer = "3".repeat(40);
    const remote = github(t, { [reviewed]: files("Reviewed copy."), [newer]: files("Different copy.") });
    const { plugins: [plugin] } = await (await preview()).json();
    const input = { listed: entry.id, directory: plugin.directory, fingerprint: plugin.fingerprint, skill: "plan" };
    assert.equal((await (await preview(input)).json()).instructions, "Reviewed copy.");
    assert.deepEqual(await stored(), []);
    entry.commit = newer;
    assert.equal((await preview(input)).status, 409);
    assert.deepEqual(remote.unexpected, []);
  });

  it("installs the reviewed commit for an admin and never asks GitHub for a branch or the newest version", async t => {
    const source = github(t, { [reviewed]: files("Read by us.") });
    const viewed = await (await preview()).json();
    assert.equal(viewed.commit, reviewed);
    assert.equal(viewed.branch, null);
    assert.equal(viewed.github, "https://github.com/" + entry.repository + "/tree/" + reviewed + "/" + entry.directory);
    const events = captureProductEvents(t);
    const { plugin } = await (await install({ fingerprint: viewed.plugins[0].fingerprint })).json();
    assert.deepEqual([plugin.commit, plugin.branch, plugin.listed, plugin.github], [reviewed, null, entry.id, viewed.github]);
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.action, event.properties.from_list], ["waka_plugin_changed", "install", true]);
    assert.doesNotMatch(JSON.stringify(event), /marketing|knowledge-work/i);
    assert.deepEqual(source.unexpected, []);
    assert.ok(source.calls.every(url => url.includes(reviewed)));
    const [row] = await listing();
    assert.deepEqual([row.listed, row.newer, row.update], [entry.id, false, undefined]);
    const again = await install({ fingerprint: viewed.plugins[0].fingerprint });
    assert.deepEqual([again.status, (await again.json()).error], [409, "already_installed"]);
  });

  it("refuses a source the browser adds, an unknown entry and a preview from another commit", async t => {
    const newer = "b".repeat(40);
    github(t, { [reviewed]: files("Read by us."), [newer]: files("Not read yet.") });
    const { plugins: [plugin] } = await (await preview()).json();
    for (const extra of [{ commit: newer }, { branch: "main" }, { github: "https://github.com/example/other" }, { listed: "unknown" }, { listed: "" }] as Record<string, string>[]) {
      assert.equal((await preview({ listed: entry.id, ...extra })).status, 400);
      assert.equal((await install({ fingerprint: plugin.fingerprint, ...extra })).status, 400);
    }
    // The list moved on between the preview and the confirmation. The admin has to see the new contents first.
    entry.commit = newer;
    const stale = await install({ fingerprint: plugin.fingerprint });
    assert.deepEqual([stale.status, (await stale.json()).error], [409, "preview_changed"]);
    assert.deepEqual(await stored(), []);
  });

  it("matches declarations, not mentions, without opening archives or exposing admin details", async t => {
    const tree = files("Use Gmail.");
    tree["skills/plan/SKILL.md"] = tree["skills/plan/SKILL.md"]!.replace("---\n\nUse", "metadata:\n  waka-connectors: shopify shopify https://example.org\n---\n\nUse");
    tree["skills/gmail/SKILL.md"] = "---\nname: gmail\ndescription: Use Gmail.\n---\n\nRead mail.";
    const source = github(t, { [reviewed]: tree });
    const plugin = await installed();
    source.calls.length = 0;
    as(member);
    const forApp = (service: string, id?: string) => catalogRoute(new Request("http://localhost/api?skillsFor=" + service), ctx(id));
    const [row] = await listing();
    assert.deepEqual(row.skills.find((s: { name: string }) => s.name === "plan").connectors, ["shopify"]);
    assert.equal(row.skills.find((s: { name: string }) => s.name === "gmail").connectors, undefined);
    assert.deepEqual((await (await forApp("shopify")).json()).skills.filter((s: { plugin?: string }) => s.plugin), [{ name: "plan", plugin: plugin.id }]);
    assert.deepEqual((await (await forApp("gmail")).json()).skills.filter((s: { plugin?: string }) => s.plugin), []);
    assert.equal((await forApp("bad%2Fkey")).status, 400);
    as(stranger);
    assert.equal((await forApp("shopify")).status, 404);
    as(offAdmin);
    assert.equal((await forApp("shopify", offOrgId)).status, 404);
    assert.deepEqual(source.calls, []);
  });

  it("finds declared platform aliases and keeps social and advertising requirements distinct", async t => {
    const tree = files("Mention Google Ads.");
    tree["skills/plan/SKILL.md"] = tree["skills/plan/SKILL.md"]!.replace("---\n\nMention", "metadata:\n  waka-connectors: facebook\n---\n\nMention");
    tree["skills/googleads/SKILL.md"] = "---\nname: googleads\ndescription: Use Google Ads.\n---\n\nNo declaration.";
    github(t, { [reviewed]: tree });
    const plugin = await installed();
    as(member);
    const skills = async (query: string) => {
      const response = await catalogRoute(new Request("http://localhost/api?skillsFor=" + query), ctx());
      assert.equal(response.status, 200);
      return (await response.json()).skills as { name: string; managed?: boolean; plugin?: string; sources?: string[] }[];
    };
    const google = await skills("googleads&unified=1");
    assert.deepEqual(google.find(s => s.name === "client-report"), { name: "client-report", managed: true, sources: ["ads"] });
    assert.ok(!google.some(s => s.plugin));
    const meta = await skills("meta&unified=1");
    assert.deepEqual(meta.find(s => s.name === "client-report")?.sources, ["ads"]);
    assert.deepEqual(meta.filter(s => s.plugin), [{ name: "plan", plugin: plugin.id, sources: ["social"] }]);
    assert.ok(!(await skills("facebook")).some(s => s.name === "client-report"));
    assert.ok(!(await skills("meta")).some(s => s.plugin));
    assert.ok((await skills("googleads")).some(s => s.name === "client-report"));
  });

  it("lets a member see the installed plugin but not preview, install or update it, and hides everything from other teams", async t => {
    const source = github(t, { [reviewed]: files("Read by us.") });
    const plugin = await installed();
    source.calls.length = 0;
    as(member);
    const [row] = await listing();
    assert.deepEqual([row.id, row.listed, row.newer, row.commit, row.github], [plugin.id, entry.id, false, undefined, undefined]);
    for (const response of [await preview(), await install({ fingerprint: plugin.fingerprint }), await check(plugin.id)]) assert.equal(response.status, 403);
    as(null);
    for (const response of [await preview(), await install({ fingerprint: "x" }), await ask(entry.id)]) assert.equal(response.status, 401);
    // Another team, and a team without the switch.
    for (const [user, team] of [[stranger, orgId], [offAdmin, offOrgId]] as const) {
      as(user);
      const catalog = await catalogRoute(new Request("http://localhost/api"), ctx(team));
      for (const response of [catalog, await preview(undefined, team), await install({ fingerprint: "x" }, team), await ask(other.id, team)]) assert.equal(response.status, 404);
    }
    assert.deepEqual(source.calls, []);
  });

  it("says when GitHub is limiting requests or cannot be read, and installs nothing", async t => {
    const source = github(t, {});
    source.failure = new Response(null, { status: 429 });
    const limited = await preview();
    assert.deepEqual([limited.status, (await limited.json()).error], [429, "rate_limit"]);
    source.failure = new Response(null, { status: 503 });
    const down = await preview();
    assert.deepEqual([down.status, (await down.json()).error], [400, "source"]);
    assert.deepEqual(await listing(), []);
  });
});

describe("updating a listed plugin", () => {
  const tracked = async () => (await db.execute(sql`SELECT 1 FROM chat_state_cache
    WHERE key_prefix = 'plugin-update-check' AND starts_with(cache_key, ${orgId + ":"})`, "objects")).length;

  it("stays out of the daily check and refuses an update that the list does not name", async t => {
    const source = github(t, { [reviewed]: files("Read by us.") });
    const plugin = await installed();
    source.calls.length = 0;
    await listing();
    assert.equal(await tracked(), 0);
    assert.equal((await check(plugin.id)).status, 400);
    assert.deepEqual(source.calls, []);
  });

  it("shows a newer reviewed commit and moves to exactly that one after the admin's review", async t => {
    const next = "c".repeat(40), later = "d".repeat(40);
    const source = github(t, { [reviewed]: files("Read by us."), [next]: files("Read again.", "1.1"), [later]: files("Read a third time.") });
    const plugin = await installed();
    entry.commit = next;
    as(member);
    assert.equal((await listing())[0].newer, true);
    as(admin);
    const viewed = await (await check(plugin.id)).json();
    assert.deepEqual([viewed.changed, viewed.commit, viewed.version, viewed.installedVersion], [true, next, "1.1", "1.0"]);
    assert.equal((await stored())[0].commit, reviewed, "a review changes nothing");
    entry.commit = later;
    assert.equal((await apply(plugin.id, viewed.review)).status, 409);
    entry.commit = next;
    const events = captureProductEvents(t);
    const { review } = await (await check(plugin.id)).json();
    await events.next();
    assert.equal((await apply(plugin.id, review)).status, 200);
    const event = await events.next();
    assert.deepEqual([event.properties.action, event.properties.from_list], ["update", true]);
    const [item] = await stored();
    assert.deepEqual([item.id, item.commit, item.branch, item.listed], [plugin.id, next, null, entry.id]);
    assert.ok(item.github!.includes("/tree/" + next + "/"));
    assert.equal((await listing())[0].newer, false);
    assert.equal(await tracked(), 0);
    assert.deepEqual(source.unexpected, []);
  });

  it("only records the new commit when it holds the same files", async t => {
    const next = "e".repeat(40);
    github(t, { [reviewed]: files("Read by us."), [next]: files("Read by us.") });
    const plugin = await installed();
    entry.commit = next;
    const viewed = await (await check(plugin.id)).json();
    assert.deepEqual([viewed.changed, viewed.review], [false, undefined]);
    const [item] = await stored();
    assert.deepEqual([item.commit, item.fingerprint, item.listed], [next, plugin.fingerprint, entry.id]);
    assert.equal((await listing())[0].newer, false);
  });

  it("leaves a plugin of the same name that an admin pinned by hand alone", async t => {
    const next = "f".repeat(40);
    github(t, { [reviewed]: files("Read by us."), [next]: files("Read again.") });
    const source = { github: "https://github.com/" + entry.repository + "/tree/" + reviewed + "/" + entry.directory, commit: reviewed, branch: "" };
    const viewed = await (await preview(source)).json();
    const form = send("POST", { ...source, directory: "", fingerprint: viewed.plugins[0].fingerprint });
    const { plugin } = await (await installRoute(form, ctx())).json();
    entry.commit = next;
    assert.equal(plugin.listed, undefined);
    assert.equal((await listing())[0].newer, undefined);
    assert.equal((await check(plugin.id)).status, 400);
  });
});

describe("asking the admins for a listed plugin", () => {
  it("emails the admins once per plugin, links to it and holds the member to the cooldown", async t => {
    Object.assign(process.env, { RESEND_API_KEY: "test", RESEND_EMAIL_DOMAIN: "waka.example" });
    const mails: { to: string | string[]; subject: string; text: string }[] = [];
    let fail = true;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      if (fail) return new Response(null, { status: 500 });
      mails.push(JSON.parse(String(init.body)));
      return Response.json({ id: "1" });
    });
    t.mock.method(console, "error", () => {});
    as(member);
    const events = captureProductEvents(t);
    const failed = await ask(entry.id);
    assert.deepEqual([failed.status, (await failed.json()).error], [502, "email_failed"]);
    fail = false;
    const answers = await Promise.all([ask(entry.id), ask(entry.id)]);
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 429]);
    assert.deepEqual(await answers.find(({ ok }) => ok)!.json(), { admins: ["Bea"] });
    assert.equal(mails.length, 1);
    assert.deepEqual([mails[0].to].flat(), [admin + "@example.com"]);
    assert.match(mails[0].subject, /Ana.*Marketing/);
    assert.ok(mails[0].text.includes("https://waka.example/connector?q=Marketing&org=" + orgId));
    assert.equal((await ask(other.id)).status, 200, "another plugin is another request");
    const outcomes = [];
    for (let i = 0; i < 4; i++) outcomes.push((await events.next()).properties.outcome);
    assert.deepEqual(outcomes.sort(), ["email_failed", "rate_limited", "sent", "sent"]);
    assert.equal((await ask("unknown")).status, 400);
    await events.none();
  });

  it("does not ask for a plugin that is already there, or without a verified admin", async t => {
    github(t, { [reviewed]: files("Read by us.") });
    await installed();
    as(member);
    const there = await ask(entry.id);
    assert.deepEqual([there.status, (await there.json()).error], [409, "already_installed"]);
    const verified = (emailVerified: boolean) => db.update(tables.user).set({ emailVerified }).where(eq(tables.user.id, admin)).returning().then(([row]) => requireRow(row));
    await verified(false);
    t.after(() => verified(true));
    const [, , third] = listedPlugins;
    const nobody = await ask(third.id);
    assert.deepEqual([nobody.status, (await nobody.json()).error], [409, "no_admin_email"]);
  });
});
