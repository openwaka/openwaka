import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, ConnectorCatalog, ConnectorService, CustomApiList, Goal, GoalList, Job, JobList, McpServerList, MemberContext, SignedInSites, SkillList } from "../../packages/protocol/src/api";

// Headless only: what a phone's pages have that a computer's do not.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
type Network = Exclude<NonNullable<NonNullable<Parameters<typeof open>[1]>["network"]>, string>;
type Routes = { [route: string]: Network[keyof Network] };
type Options = Omit<NonNullable<Parameters<typeof open>[1]>, "network">;

const BEN = { name: "Ben Ode", image: null };
const talk = (id: string, title: string, changes: Partial<Job> = {}): Job =>
  ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, reply: null, news: null, problem: null, conversation: true, pinnedAt: null, archivedAt: null, ...changes });
const shared: Job["task"] = { id: "t", status: "active", visibility: "org", canManage: true, schedule: { kind: "weekly", time: "09:00", weekdays: [1] }, channel: "slack", room: null };
const list = (...mine: Job[]) => ({ body: { mine, team: [] } satisfies JobList });

/** A phone of a member of a team. A route of `network` answers before the usual one. */
async function start(network: Routes = {}, options: Options = {}) {
  const app = await open("./App.tsx", {
    platform: "ios", width: 402, height: 874, localeSettings: { languages: ["en"] }, ...options,
    storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" },
    network: {
      ...network,
      [`GET ${SERVER}/api/me/context*`]: network[`GET ${SERVER}/api/me/context*`] ?? { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }], user: { name: "Ann Lee", image: null }, goals: true } satisfies MemberContext },
      [`GET ${ORG}/jobs`]: network[`GET ${ORG}/jobs`] ?? list(talk("plan", "Weekly plan")),
      [`GET ${ORG}/jobs?archived=1`]: network[`GET ${ORG}/jobs?archived=1`] ?? list(),
      [`GET ${SERVER}/eve/v1/web*`]: network[`GET ${SERVER}/eve/v1/web*`] ?? { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: "Hello." }] }], pending: [], handled: ["hello"] } satisfies ChatHistory },
    },
  });
  await app.waitFor("id:ask");
  return app;
}
const top = (app: App, selector: string) => app.layout(selector)!.y;
/** Pulls the page down, as a thumb does. */
const pull = (app: App, selector: string) => app.drag(selector, { y: 260 });

test("keeps the search where it is from the first moment, and when the list does not come", async () => {
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  let down = true;
  const app = await start({ [`GET ${ORG}/jobs`]: async () => { await waiting; return down ? { status: 503 } : list(talk("plan", "Weekly plan")); } });
  await app.waitFor("id:job-search");
  const before = top(app, "id:ask");
  answer();
  await app.waitFor("text:Couldn't load this");
  expect([app.count("id:job-search"), top(app, "id:ask")]).toEqual([1, before]);
  down = false;
  await app.press("role:button[Try again]");
  await app.waitFor("id:job-plan");
  expect([app.count("id:job-search"), top(app, "id:ask")]).toEqual([1, before]);
});

test("marks on the home page only the jobs that others see, and says who", async () => {
  const app = await start({
    [`GET ${ORG}/jobs`]: list(talk("a", "Asks", { state: "asks" }), talk("s", "Shared", { task: shared })),
  });
  await app.waitFor("id:job-s");
  expect(app.accessibility("id:job-s")?.name).toContain("Everyone in Green Foods");
  expect(app.accessibility("id:job-a")?.name).not.toContain("Only you");
});

test("offers something to begin with once everything is archived", async () => {
  const app = await start({ [`GET ${ORG}/jobs`]: list(), [`GET ${ORG}/jobs?archived=1`]: list(talk("old", "Old idea", { archivedAt: "2026-12-20T08:00:00Z" })) });
  await app.waitFor("id:archived");
  expect(app.count("text:Compare 2 competitors")).toBe(1);
});

test("reads a page again when it is pulled down, and keeps what it shows when the server does not answer", async () => {
  let down = false;
  const jobs = [talk("plan", "Weekly plan")];
  const goals: Goal[] = [];
  const app = await start({ [`GET ${ORG}/jobs`]: () => down ? { status: 503 } : list(...jobs), [`GET ${ORG}/goals`]: () => ({ body: { goals } satisfies GoalList }) });
  await app.waitFor("id:job-plan");
  jobs.unshift(talk("stock", "Stock check"));
  await pull(app, "id:job-plan");
  await app.waitFor("id:job-stock");
  down = true;
  await pull(app, "id:job-plan");
  await app.waitFor("text:Couldn't refresh. Try again in a moment.");
  expect(app.count("id:job-plan")).toBe(1);
  await app.waitFor("text:Couldn't refresh. Try again in a moment.", { state: "gone" });
});

const none = { active: 0, reconnecting: 0, expired: 0 };
const service = (name: string, active = 0): ConnectorService => ({
  service: name.toLowerCase(), displayName: name, iconUrl: null, description: `About ${name}`, searchAliases: [], categoryIds: [],
  accounts: { ...none, active, personal: { ...none, active }, team: none, shared: none },
});
/** Opens one of the pages behind the member's picture. */
async function openPage(app: App, name: string, id: string) {
  await app.press("role:button[Your account]");
  await app.press(`id:account-panel >> text:${name}`);
  await app.waitFor("text:Sign out", { state: "gone" });
  await app.waitFor(`id:${id}`);
}

test("has a way on when the search finds no tool, and shows what was added that way", async () => {
  let apis: CustomApiList["apis"] = [];
  const saved: unknown[] = [];
  const app = await start({
    [`GET ${ORG}/connectors`]: { body: { runtime: "ready", canManage: true, categories: [], services: [service("Gmail", 1), service("Shopify")] } as unknown as ConnectorCatalog },
    [`GET ${ORG}/browser-sign-ins`]: { body: { offered: true, available: true, signIns: [] } satisfies SignedInSites },
    [`GET ${ORG}/mcp-servers`]: { body: { canManage: true, servers: [] } satisfies McpServerList },
    [`GET ${ORG}/custom-apis`]: () => ({ body: { canManage: true, apis } satisfies CustomApiList }),
    [`POST ${ORG}/custom-apis`]: ({ body }: { body?: string | null }) => { saved.push(JSON.parse(body!)); apis = [{ id: "erp", name: "Stock", baseUrl: "https://stock.green.test/v1" }]; return { status: 201, body: {} }; },
  });
  await openPage(app, "Tools", "tools");
  // The logos make room for rows of the same services.
  await app.waitFor("role:button[Gmail]");
  await app.press("role:button[Connected]");
  await app.waitFor("id:service-gmail");
  expect([app.count("role:button[Gmail]"), app.accessibility("role:button[Connected]")?.expanded]).toEqual([0, true]);

  await app.type("id:tool-search", "Stock");
  await app.waitFor("text:No match for “Stock”");
  await app.press("role:button[Connect it another way]");
  await app.press("id:not-listed >> text:Use an API key");
  await app.type("label:API address", "stock.green.test/v1");
  await app.type("label:API key", "secret");
  await app.press("id:not-listed >> role:button[Connect]");
  await app.waitFor("id:tools >> text:stock.green.test");
  expect([saved.length, app.value("id:tool-search"), app.count("role:button[APIs]")]).toEqual([1, "", 1]);
});

test("empties a search on a page at once", async () => {
  const app = await start({ [`GET ${ORG}/skills`]: { body: { skills: [{ name: "weekly-report", description: "Sums up the week", enabled: true }], managed: [] } as unknown as SkillList } });
  await openPage(app, "Skills", "skills");
  await app.type("id:skill-search", "zebra");
  await app.waitFor("text:Weekly report", { state: "gone" });
  await app.press("role:button[Clear]");
  await app.waitFor("text:Weekly report");
  expect([app.value("id:skill-search"), app.count("role:button[Clear]")]).toEqual(["", 0]);
});
