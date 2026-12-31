import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, ConnectorCatalog, ConnectorService, CustomApiList, Goal, GoalList, Job, JobDetail, JobList, McpServerList, MemberContext, SignedInSites, SkillList, SlackChannels, SlackPeople, SlackPerson, SlackStatus } from "../../packages/protocol/src/api";
import { promptAnswers } from "../../packages/protocol/src/web-chat";

// Headless only: what a phone's pages have that a computer's do not.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
type Network = Exclude<NonNullable<NonNullable<Parameters<typeof open>[1]>["network"]>, string>;
type Routes = { [route: string]: Network[keyof Network] };
type Options = Omit<NonNullable<Parameters<typeof open>[1]>, "network">;

const BEN = { name: "Ben Ode", image: null };
const talk = (id: string, title: string, changes: Partial<Job> = {}): Job =>
  ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, cancels: 0, reply: null, news: null, problem: null, conversation: true, pinnedAt: null, archivedAt: null, ...changes });
const shared: Job["task"] = { id: "t", status: "active", visibility: "org", canManage: true, schedule: { kind: "weekly", time: "09:00", weekdays: [1] }, channel: "slack", room: null };
const list = (...mine: Job[]) => ({ body: { mine, team: [] } satisfies JobList });

/** A phone of a member of a team. A route of `network` answers before the usual one. `shows` is what there is first, for a member who is new. */
async function start(network: Routes = {}, options: Options = {}, shows = "id:ask") {
  const app = await open("./App.tsx", {
    platform: "ios", width: 402, height: 874, localeSettings: { languages: ["en"] }, ...options,
    storage: { server: SERVER, token: "session.signature", ...(shows === "id:ask" && { "welcomed:org": "1" }) },
    network: {
      ...network,
      [`GET ${SERVER}/api/me/context*`]: network[`GET ${SERVER}/api/me/context*`] ?? { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }], user: { name: "Ann Lee", image: null }, goals: true } satisfies MemberContext },
      [`GET ${ORG}/jobs`]: network[`GET ${ORG}/jobs`] ?? list(talk("plan", "Weekly plan")),
      [`GET ${ORG}/jobs?archived=1`]: network[`GET ${ORG}/jobs?archived=1`] ?? list(),
      [`GET ${SERVER}/eve/v1/web*`]: network[`GET ${SERVER}/eve/v1/web*`] ?? { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: "Hello." }] }], pending: [], handled: ["hello"] } satisfies ChatHistory },
    },
  });
  await app.waitFor(shows);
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
  // Not from a row: on a slow machine its finger would rest there for long enough to open the menu of the row.
  jobs.unshift(talk("stock", "Stock check"));
  await pull(app, "text:Jobs from me");
  await app.waitFor("id:job-stock");
  // Until the sign of the first pull is gone, another one does nothing.
  await app.wait(700);
  down = true;
  await pull(app, "text:Jobs from me");
  await app.waitFor("text:Couldn't refresh. Try again in a moment.");
  expect(app.count("id:job-plan")).toBe(1);
  await app.waitFor("text:Couldn't refresh. Try again in a moment.", { state: "gone" });

  down = false;
  await openPage(app, "Goals", "goals");
  await app.waitFor("id:goals >> text:No goals yet");
  goals.push({ id: "g", title: "Fill the launch week", state: "active", mine: true, owner: { name: "Ann Lee" }, steps: { done: 0, total: 0 }, nextCheckAt: null, endedAt: null });
  await pull(app, "text:No goals yet");
  await app.waitFor("text:Fill the launch week");
});

test("keeps the docs and the chat apps on the screen when they cannot be read again", async () => {
  let down = false;
  const or = (answer: object) => () => down ? { status: 503 } : answer;
  const app = await start({
    [`GET ${ORG}/docs*`]: or({ body: { items: [{ id: "plan", title: "Q3 plan", kind: "doc", creatorName: "Ann", version: { createdAt: "2026-12-20T08:00:00Z" } }], nextOffset: null, total: 1 } }),
    [`GET ${ORG}/channels/telegram`]: or({ body: { available: true, linked: false, openUrl: null, pendingUntil: null } }),
  } as Routes);
  await openPage(app, "Docs", "docs");
  await app.waitFor("text:Q3 plan");
  down = true;
  await pull(app, "text:Q3 plan");
  await app.waitFor("text:Couldn't refresh. Try again in a moment.");
  expect([app.count("text:Q3 plan"), app.count("text:Couldn't load this")]).toEqual([1, 0]);
  down = false;
  await app.press("role:button[Home]");
  await app.waitFor("id:docs", { state: "gone" });
  await openPage(app, "Chat apps", "chat-apps");
  await app.waitFor("text:Telegram");
  down = true;
  await pull(app, "text:Telegram");
  await app.waitFor("text:Couldn't load this");
  expect(app.count("text:Telegram")).toBe(1);
});

const none = { active: 0, reconnecting: 0, expired: 0 };
const service = (name: string, active = 0): ConnectorService => ({
  service: name.toLowerCase(), displayName: name, iconUrl: null, description: `About ${name}`, searchAliases: [], categoryIds: [],
  accounts: { ...none, active, personal: { ...none, active }, team: none, department: none, shared: none },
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

const slack = { body: { configured: true, connected: true, workspaceName: "Green Foods", connectedAt: "2026-12-20T08:00:00Z", canManage: true, installUrl: "/x", openUrl: null } as unknown as SlackStatus };
const person = (index: number, state: SlackPerson["state"]) => ({ id: `U${index}`, name: `Person ${index}`, image: null, state }) as SlackPerson;
const people = (...states: SlackPerson["state"][]) => ({ body: { people: states.map((state, index) => person(index, state)), message: "Hi" } satisfies SlackPeople });

/** A new member picks their first update, which reaches the server when `arrive` is called. */
async function pickUpdate(options: Options = {}) {
  let arrive = () => {};
  const waiting = new Promise<void>((resolve) => { arrive = resolve; });
  const jobs: Job[] = [];
  const asked: { job: string; platform: string }[] = [];
  const app = await start({
    [`GET ${ORG}/jobs`]: () => list(...jobs),
    [`GET ${ORG}/channels/slack`]: slack, [`GET ${ORG}/channels/slack/people`]: people("new"),
    [`GET ${ORG}/connectors`]: { body: { runtime: "ready", canManage: true, categories: [], services: [] } },
    [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [], pending: [], handled: [] } satisfies ChatHistory },
    [`POST ${SERVER}/eve/v1/web`]: async ({ body }: { body?: string | null }) => {
      await waiting;
      jobs.push(talk((JSON.parse(body!) as { id: string }).id, "Competitor prices", { state: "working" }));
      const progress = `data: ${JSON.stringify({ type: "data-task", id: "progress", data: { status: "in_progress", title: "Looking at 3 shops" } })}\n\n`;
      return { headers: { "content-type": "text/event-stream" }, body: progress, parts: [{ body: "", delay: 60_000 }] };
    },
    [`POST ${ORG}/reminders`]: ({ body }: { body?: string | null }) => { asked.push(JSON.parse(body!)); return { status: 201, body: { reminder: {}, firstResultSent: false } }; },
  } as Routes, options, "id:updates");
  await app.waitFor("text:Competitor prices");
  await app.press("text:Competitor prices");
  await app.waitFor("text:Getting your first update");
  return { app, jobs, asked, arrive };
}

test("says what Setall does for the first update, and lets the member go before the server has it", async () => {
  const { app, jobs, asked, arrive } = await pickUpdate();
  await app.press("role:button[Don't wait]");
  await app.waitFor("id:ask");
  expect([app.count("text:Competitor prices"), asked.length]).toEqual([0, 0]);
  arrive();
  await app.waitFor("text:Competitor prices");
  await app.waitUntil(() => asked.length > 0);
  expect(asked.map(({ job, platform }) => [job, platform])).toEqual([[jobs[0]!.id, "slack"]]);

  const other = await pickUpdate();
  await other.app.waitFor("id:working");
  other.arrive();
  await other.app.waitFor("id:working >> text:Looking at 3 shops");
});

test("tells a member who left when their first update never reached the server", async () => {
  const { app, asked } = await pickUpdate({ clock: {} });
  await app.press("role:button[Don't wait]");
  await app.waitFor("id:ask");
  await app.clock!.runFor(33_000);
  await app.waitFor("text:“Competitor prices” didn't start. Choose it again.");
  expect(asked).toEqual([]);
});

test("counts only those who were invited where it says how many of them came", async () => {
  const app = await start({ [`GET ${ORG}/channels/slack`]: slack, [`GET ${ORG}/channels/slack/people`]: people("joined", "invited", "invited", "new") });
  await app.waitFor("text:1 joined out of 3 invited");
});

// The modules of the phone's own app are not in a headless run, so the camera is a stand-in and the rest is the app's.
test("takes a photo for a message where the phone has a camera, and says what to do when it may not", async () => {
  const app = await open("./camera.fixture.tsx", { platform: "ios", localeSettings: { languages: ["en"] } });
  const take = async () => {
    await app.press("id:attach");
    await app.waitFor("role:menuitem[Take photo]");
    await app.press("role:menuitem[Take photo]");
  };
  await app.press("id:attach");
  await app.waitFor("role:menuitem[Files]");
  const tops = ["Take photo", "Photos", "Files"].map((name) => top(app, `role:menuitem[${name}]`));
  expect(tops).toEqual([...tops].sort((one, other) => one - other));
  await app.press("role:menuitem[Take photo]");
  await app.waitFor("text:Setall can't use the camera. Allow it in system settings.");
  await take();
  await app.waitFor("text:Couldn't take the photo");
  expect(app.count("text:Setall can't use the camera. Allow it in system settings.")).toBe(0);
  await app.press("role:button[Try again]");
  await app.waitFor("id:upload >> text:photo.jpg");
  expect(app.count("text:Couldn't take the photo")).toBe(0);
});

test("offers no camera where there is none", async () => {
  const app = await start();
  await app.press("id:ask");
  await app.waitFor("id:attach");
  await app.press("id:attach");
  await app.waitFor("role:menuitem[Photos]");
  expect(app.count("role:menuitem[Take photo]")).toBe(0);
});

const daily: Job["task"] = { id: "task", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5, 6, 7] }, channel: "web", room: null };
const read = (...jobs: Job[]) => Object.fromEntries(jobs.map((job) => [`GET ${ORG}/jobs/${job.id}`, { body: { ...job, results: [] } satisfies JobDetail }]));

test("closes the options of a job after a choice, and says at once under its messages what became of it", async () => {
  const stock = talk("stock", "Stock check", { task: daily });
  const app = await start({ [`GET ${ORG}/jobs`]: list(stock), ...read(stock), [`PATCH ${ORG}/reminders/task`]: { delay: 1500, body: {} } });
  await app.press("id:job-stock");
  await app.waitFor("id:schedule >> text:Every day at 8:30 AM");
  await app.press("id:bar");
  await app.press("text:Pause");
  await app.waitFor("role:button[Rename]", { state: "gone" });
  // The server has not answered yet.
  await app.waitFor("id:schedule >> text:Paused: Every day at 8:30 AM", { timeout: 1000 });
});

test("turns a paused job on again with a new time, as its button says, and marks where the result goes now", async () => {
  const stock = talk("stock", "Stock check", { state: "paused", task: { ...daily, status: "paused" } });
  const asked: unknown[] = [];
  const app = await start({
    [`GET ${ORG}/channels/slack`]: slack, [`GET ${ORG}/channels/slack/people`]: people("new"), [`GET ${ORG}/jobs`]: list(stock), ...read(stock),
    [`GET ${ORG}/channels/slack/join`]: { body: { channels: [{ id: "C1", name: "sales", isMember: true, isExternal: false, people: 7 }], missingScope: false } satisfies SlackChannels },
    [`PATCH ${ORG}/reminders/task`]: ({ body }: { body?: string | null }) => { asked.push(JSON.parse(body!)); return { body: {} }; },
  } as Routes);
  await app.press("id:job-stock");
  await app.press("role:button[Change When it runs]");
  await app.press("role:checkbox[Sunday]");
  await app.press("role:button[Save and resume, 8:30 AM]");
  await app.waitUntil(() => asked.length === 1);
  expect(asked).toEqual([{ schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5, 6] }, status: "active" }]);
  await app.waitFor("role:checkbox[Sunday]", { state: "gone" });

  await app.press("id:bar");
  await app.press("text:Where the result goes");
  await app.waitFor("text:#sales");
  expect(app.accessibility("role:button[This conversation]")?.selected).toBe(true);
  expect(app.count("text:Once results go to Slack, they can't come back to this app. For that, create a new automation.")).toBe(1);
});

test("only says when a teammate's job runs to whoever may not change that", async () => {
  const stock = talk("stock", "Stock check", { from: BEN, conversation: undefined, task: { ...daily, visibility: "org", canManage: false } });
  const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: [], team: [stock] } satisfies JobList }, ...read(stock), [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [], pending: [], handled: [] } satisfies ChatHistory } });
  await app.press("id:job-stock");
  await app.waitFor("id:bar >> text:Everyone in Green Foods");
  await app.press("id:bar");
  await app.waitFor("role:button[Pause]");
  expect([app.count("text:When it runs"), app.count("role:button[Every day at 8:30 AM When it runs]"), app.enabled("role:button[Pause]")]).toEqual([1, 0, true]);
});

test("leads to the chat app where a job asks, and says who sees the job in its bar", async () => {
  const mail = talk("mail", "Mail digest", { state: "asks", task: { ...daily, channel: "slack" } });
  const run = { id: "run", at: "2026-12-20T08:00:00Z", status: "awaiting_continuation", text: "", files: [] };
  const app = await start({
    [`GET ${ORG}/channels/slack`]: { body: { ...slack.body, openUrl: "https://slack.com/app_redirect?app=A&team=T" } }, [`GET ${ORG}/channels/slack/people`]: people("new"),
    [`GET ${ORG}/jobs`]: list(mail), [`GET ${ORG}/jobs/mail`]: { body: { ...mail, results: [run] } satisfies JobDetail },
  } as Routes);
  await app.press("id:job-mail");
  await app.press("role:button[Open Slack]");
  expect(app.openedUrls()).toEqual(["https://slack.com/app_redirect?app=A&team=T"]);
  expect(app.count("id:bar >> text:Only you")).toBe(1);
});

test("gives what waits for the person the same color in the bar of the conversation as on the home page", async () => {
  const card = `Lower the price?  \n\n1. Approve\n2. Deny\n\n${promptAnswers("price", ["approve", "deny"])}`;
  for (const [colorScheme, amber] of [["light", "#8a5300ff"], ["dark", "#fbbf24ff"]] as const) {
    const app = await start({
      [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "ask", role: "assistant", parts: [{ type: "text", text: card }] }], pending: [], handled: ["ask"] } satisfies ChatHistory },
    }, { colorScheme });
    await app.waitFor("id:ask >> text:1 thing needs your OK");
    const home = app.spanStyle("id:ask >> text:1 thing needs your OK").color;
    await app.press("id:ask");
    await app.waitFor("id:bar >> text:1 thing needs your OK");
    expect([home, app.spanStyle("id:bar >> text:1 thing needs your OK").color]).toEqual([amber, amber]);
  }
});

test("asks for a new name with the keyboard ready", async () => {
  const app = await start();
  await app.longPress("id:job-plan");
  await app.press("role:button[Rename]");
  await app.waitFor("id:job-name");
  await app.wait(700);
  await app.keyboard.press("enter");
  await app.waitFor("id:job-name", { state: "gone" });
});

test("copies a whole reply under it, says only once that words did not go out, and has room for a finger on each button", async () => {
  const reply = "Three are open.\n\n```sql\nselect 1\n```";
  const app = await start({
    [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "q", role: "user", parts: [{ type: "text", text: "Which?" }] }, { id: "a", role: "assistant", parts: [{ type: "text", text: reply }] }], pending: [], handled: ["q"] } satisfies ChatHistory },
    [`POST ${SERVER}/eve/v1/web`]: { status: 503 },
  });
  await app.press("id:ask");
  await app.waitFor("role:button[Copy message]");
  for (const name of ["Copy", "Copy message"]) {
    const { width, height } = app.layout(`role:button[${name}]`)!;
    expect([width, height]).toEqual([44, 44]);
  }
  await app.press("role:button[Copy message]");
  await app.waitFor("role:button[Copied]");
  expect(app.clipboard()).toContain("Three are open.");
  await app.waitFor("role:button[Copied]", { state: "gone" });
  await app.type("id:composer", "And the oldest?");
  await app.press("role:button[Send]");
  await app.waitFor("id:unsent");
  expect([app.count("text:Not sent"), app.count("id:bar >> text:Only you")]).toEqual([1, 1]);
});
