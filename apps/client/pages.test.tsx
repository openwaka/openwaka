import { expect, open, test, type App } from "nsh/test";

import type {
  ConnectorDetail, ConnectorService, DocRequestReply, DocRequests, EventAutomation, EventList, EventSource, Goal, GoalList, Job, JobList, MemberContext, NewTask, ScheduledTask, SlackChannels, SlackStatus, TaskList, TaskRunStarted, Waiting, WaitingItem,
} from "../../packages/protocol/src/api";
import { MORNING_UPDATES, updateOf, updateRequest } from "../../packages/protocol/src/morning-updates";

// Headless only: the platforms' test hosts have no manual clock.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;
const PHONE = { platform: "ios" } as const;
/** A Wednesday morning where the tests run. */
const NOW = new Date(2026, 11, 30, 9, 0);
const at = (days: number, hour = 8, minute = 30) => new Date(2026, 11, 30 + days, hour, minute).toISOString();
const ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

type Request = { url: string; body?: string | null };
type Network = Record<string, unknown>;
const bodyOf = (request: Request) => JSON.parse(request.body!) as Record<string, unknown>;

const ANN = { id: "ann", name: "Ann Lee", image: null };
const EVERY_DAY = { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5, 6, 7] } as const;
const task = (id: string, title: string, changes: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id, title, instruction: `Do ${title}`, status: "active", visibility: "personal", canManage: true, schedule: { ...EVERY_DAY, weekdays: [...EVERY_DAY.weekdays] }, timeZone: ZONE,
  channel: "slack", chatId: "D1", chatType: "p2p", mine: true, createdBy: ANN, createdAt: at(-30), nextRunAt: at(1), runs: [], ...changes,
});
const SHOP: EventSource = { name: "Shop", kind: "webhook", slackChannelId: null, appTriggerId: null, appTriggerConfig: null, connectionId: null, missingSubscription: false, lastEventAt: null, lastCheckAt: null, lastError: null };
/** One that starts with an event: a request of the member's own shop, unless `source` says something else. */
const event = (id: string, title: string, { source, ...changes }: Partial<Omit<EventAutomation, "source">> & { source?: Partial<EventSource> } = {}): EventAutomation => ({
  id, title, instruction: `Do ${title}`, filterDescription: null, status: "active", createdBy: ANN, createdAt: at(-20), canManage: true, deliveryChannel: "web", deliveryPlatform: null,
  lastRunAt: null, lastRun: null, lastError: null, ...changes, source: { ...SHOP, ...source },
});
const NONE = { active: 0, reconnecting: 0, expired: 0 };
const service = (id: string, displayName: string, accounts = {}): ConnectorService =>
  ({ service: id, displayName, iconUrl: null, description: displayName, searchAliases: [], categoryIds: [], accounts: { ...NONE, personal: NONE, department: NONE, shared: NONE, team: NONE, ...accounts } });
const job = (id: string, title: string, own: ScheduledTask, room: string | null = null): Job => ({
  id, title, service: null, state: "idle", at: at(0), from: null, cancels: own.canManage && (own.status === "active" || own.status === "paused") ? 1 : 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null,
  task: { id: own.id, status: own.status, visibility: own.visibility, canManage: own.canManage, schedule: own.schedule, channel: own.channel, room },
});

/** A team on Slack with the tasks `items` and those that start with an event, which the app can change. */
function team(items: ScheduledTask[], { slack = true, services = [] as ConnectorService[], jobs = [] as Job[], upcoming = [] as NonNullable<TaskList["upcoming"]>, events = [] as EventAutomation[] } = {}) {
  const calls: { call: string; body?: Record<string, unknown> }[] = [];
  const server = {
    items, events, services, calls, refuses: null as string | null,
    network: {
      [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", goals: true, activity: true, organizations: [{ id: "org", name: "Northshore", role: "admin" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
      [`GET ${ORG}/jobs`]: { body: { mine: jobs, team: [] } satisfies JobList },
      [`GET ${ORG}/channels/slack`]: { body: { configured: true, connected: slack, workspaceName: "Northshore", canManage: true, installUrl: null, openUrl: null, connectedAt: null } satisfies SlackStatus },
      [`GET ${ORG}/channels/slack/join`]: { body: { channels: [{ id: "C1", name: "sales", isMember: true, isExternal: false, people: 7 }], missingScope: false } satisfies SlackChannels },
      [`GET ${ORG}/channels/*`]: { status: 404 },
      [`GET ${ORG}/connectors`]: () => ({ body: { runtime: "ready", canManage: true, categories: [], services: server.services } }),
      [`GET ${ORG}/reminders*`]: ({ url }: Request) => ({
        body: { items: server.items, hasMore: false, targets: [{ platform: "web" }, { platform: "telegram" }], ...(url.includes("from=") && { upcoming }) } satisfies TaskList,
      }),
      [`GET ${ORG}/event-triggers`]: () => ({ body: { items: server.events } satisfies EventList }),
      [`PATCH ${ORG}/event-triggers/handlers/*`]: (request: Request) => {
        const id = request.url.split("/").at(-1)!;
        const body = bodyOf(request);
        calls.push({ call: `PATCH event ${id}`, body });
        if (server.refuses) return { status: server.refuses === "app_resume_unavailable" ? 409 : 404, body: { error: server.refuses } };
        server.events = server.events.map((item) => item.id === id ? { ...item, ...body } : item);
        return { body: { handler: server.events.find((item) => item.id === id) } };
      },
      [`DELETE ${ORG}/event-triggers/handlers/*`]: ({ url }: Request) => {
        calls.push({ call: `DELETE event ${url.split("/").at(-1)}` });
        if (server.refuses) return { status: 500, body: { error: server.refuses } };
        server.events = server.events.filter((item) => item.id !== url.split("/").at(-1));
        return { body: { ok: true } };
      },
      [`POST ${ORG}/reminders/*`]: ({ url }: Request) => {
        calls.push({ call: `POST ${url.slice(ORG.length + 1)}` });
        return server.refuses ? { status: 409, body: { error: server.refuses } } : { status: 201, body: { ok: true, occurrenceId: "run", reused: false, status: "pending" } satisfies TaskRunStarted };
      },
      [`POST ${ORG}/reminders`]: (request: Request) => {
        const body = bodyOf(request);
        calls.push({ call: "POST reminders", body });
        if (server.refuses) return { status: 400, body: { error: server.refuses } };
        const made = task(`new${server.items.length}`, String(body.title), { instruction: String(body.instruction), channel: body.platform as ScheduledTask["channel"], schedule: body.schedule as ScheduledTask["schedule"] });
        server.items = [made, ...server.items];
        return { status: 201, body: { reminder: { id: made.id } } as unknown as NewTask };
      },
      [`PATCH ${ORG}/reminders/*`]: (request: Request) => {
        const id = request.url.split("/").at(-1)!;
        const body = bodyOf(request);
        calls.push({ call: `PATCH ${id}`, body });
        if (server.refuses) return { status: 403, body: { error: server.refuses } };
        server.items = server.items.map((item) => item.id === id ? { ...item, ...body } as ScheduledTask : item);
        // The answer has no runs, which are only in the list.
        return { body: { reminder: { ...server.items.find((item) => item.id === id), runs: [] } } };
      },
      [`DELETE ${ORG}/reminders/*`]: ({ url }: Request) => {
        calls.push({ call: `DELETE ${url.split("/").at(-1)}` });
        if (server.refuses) return { status: 500, body: { error: server.refuses } };
        server.items = server.items.filter((item) => item.id !== url.split("/").at(-1));
        return { body: { ok: true } };
      },
    } as Network,
  };
  return server;
}

const NAMES = { tasks: "Automations", activity: "Activity", goals: "Goals", apps: "Chat apps", tools: "Integrations" };
/** Goes to a page: with the sidebar of a wide window, or behind the member's picture on a phone. */
async function visit(app: App, page: keyof typeof NAMES) {
  if (app.count("id:sidebar")) return app.press(`id:nav-${page}`);
  await app.press("role:button[Your account]");
  await app.press(`text:${NAMES[page]}`);
  // The panel covers the page that it opened until it has slid away.
  await app.waitFor("text:Sign out", { state: "gone" });
}
/** Opens one page as a member who reads English with American hours. */
async function show(page: keyof typeof NAMES, network: Network, device: object = COMPUTER) {
  const app = await open("./App.tsx", {
    storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" }, locale: "en-US", localeSettings: { languages: ["en"], hourCycle: "h12" }, clock: { time: NOW },
    ...device, network: { [`GET ${ORG}/activity`]: { body: { waiting: [] } satisfies Waiting }, ...network } as never,
  });
  await app.waitFor("id:ask");
  await visit(app, page);
  return app;
}
const inside = (app: App, scope: string) => app.texts(scope).join(" ");
/** What a row says, in one string as nsh gives it. */
const line = (...texts: string[]) => texts.join("");

const DAYS = [
  task("sales", "Store sales", { instruction: updateRequest("sales", "Shopify", "message", "en") }),
  task("stock", "Stock check", { status: "paused", channel: "web", nextRunAt: null }),
  task("ads", "Ad spend", { mine: false, visibility: "org", chatType: "group", createdBy: { id: "ben", name: "Ben Hall", image: null }, runs: [{ id: "r1", status: "failed", reason: null, trigger: "schedule", runAt: at(0) }] }),
  task("old", "Old launch", { status: "completed", schedule: { kind: "once", at: "2026-12-01T09:00" }, nextRunAt: null }),
];

test("lists the tasks that still run, with their state, time and place", async () => {
  const app = await show("tasks", team(DAYS, { jobs: [job("j", "Ad spend", DAYS[2]!, "ads"), job("s", "Store sales", DAYS[0]!)] }).network);
  await app.waitFor("id:task-list");
  expect(app.count("id:task")).toBe(3);
  expect(inside(app, "id:task >> nth=0")).toContain(line("Store sales", "Active", "Every day at 8:30 AM", "Slack, only you", "Next run tomorrow, 8:30 AM"));
  expect(inside(app, "id:task >> nth=1")).toContain(line("Stock check", "Paused", "Every day at 8:30 AM", "Web chat"));
  expect(inside(app, "id:task >> nth=2")).toContain(line("Ad spend", "Failing", "Every day at 8:30 AM", "#ads"));
  // A paused task cannot run now.
  expect(app.count("role:button[Run now Store sales]")).toBe(1);
  expect(app.count("role:button[Run now Stock check]")).toBe(0);
  await app.press("id:task-list >> role:button[Store sales]");
  await app.waitUntil(() => app.accessibility("id:job-s")?.selected === true);
});

test("filters by state, by words, and shows the finished ones on their own", async () => {
  const app = await show("tasks", team(DAYS).network);
  await app.waitFor("id:task-list");
  await app.press("role:radio[Paused 1]");
  expect(inside(app, "id:task-list")).toContain("Stock check");
  expect(app.count("id:task")).toBe(1);
  await app.press("role:radio[All 3]");
  await app.type("id:find", "ben");
  await app.waitUntil(() => app.count("id:task") === 1);
  expect(inside(app, "id:task-list")).toContain("Ad spend");
  await app.type("id:find", "nothing like this");
  await app.press("role:button[Clear filters]");
  expect(app.count("id:task")).toBe(3);
  await app.press("role:radio[Finished 1]");
  await app.waitFor("text:Old launch");
  expect(app.count("id:task")).toBe(1);
  // With nothing that starts with an event there is no other trigger to choose.
  expect(app.count("id:trigger")).toBe(0);
});

test("runs, pauses and ends a task, and says when the server refuses", async () => {
  const server = team(DAYS.slice(0, 1));
  const app = await show("tasks", server.network);
  await app.press("role:button[Run now Store sales]");
  await app.waitUntil(() => server.calls.length === 1);
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Pause]");
  await app.waitFor("role:radio[Active 0]");
  // The menu is on its way out.
  await app.wait(300);
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Turn on again]");
  await app.waitFor("role:radio[Active 1]");
  await app.wait(300);
  server.refuses = "channel_not_connected";
  await app.press("role:button[Run now Store sales]");
  await app.waitFor("text:Slack isn't connected to Setall any more. Connect it again in Chat apps.");
  server.refuses = null;
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Delete]");
  await app.waitFor("text:Delete “Store sales”?");
  await app.press("role:button[Delete]");
  await app.waitFor("text:No automations yet");
  expect(server.calls).toEqual([
    { call: "POST reminders/sales/run" }, { call: "PATCH sales", body: { status: "paused" } }, { call: "PATCH sales", body: { status: "active" } }, { call: "POST reminders/sales/run" }, { call: "DELETE sales" },
  ]);
});

test("offers a teammate's task only what the member may do", async () => {
  const own = { mine: false, canManage: false, createdBy: { id: "ben", name: "Ben Hall", image: null } };
  const server = team([task("team", "Team digest", { ...own, visibility: "org" })]);
  const app = await show("tasks", server.network);
  await app.press("role:button[More Team digest]");
  await app.waitFor("role:menuitem[Pause]");
  expect(["Open", "Pause", "Run now", "Turn on again", "Change days or time", "Change where it goes", "Who can see it", "Delete"].filter((name) => app.count(`role:menuitem[${name}]`))).toEqual(["Open", "Pause"]);
  // Only its creator can turn it on again, so the app asks first.
  await app.press("role:menuitem[Pause]");
  await app.press("role:button[Cancel]");
  await app.wait(200);
  expect(server.calls).toEqual([]);
  await app.press("role:button[More Team digest]");
  await app.press("role:menuitem[Pause]");
  await app.press("role:button[Pause]");
  await app.waitUntil(() => server.calls.length === 1);
});

test("shows under the pointer too which days are chosen", async () => {
  const weekly = task("weekly", "Weekly numbers", { schedule: { kind: "weekly", time: "08:30", weekdays: [1] } });
  const app = await show("tasks", team([weekly]).network, { ...COMPUTER, colorScheme: "light" });
  await app.press("role:button[More Weekly numbers]");
  await app.press("role:menuitem[Change days or time]");
  await app.waitFor("role:button[Monday]");
  const fill = (day: string) => app.viewStyle(`role:button[${day}]`)!.backgroundColor ?? null;
  expect([fill("Monday"), fill("Tuesday")]).toEqual(["#e6eafdff", null]);
  await app.hover("role:button[Monday]");
  expect(fill("Monday")).toBe("#e6eafdcc");
});

test("changes the days and time, turns a task off, and moves it to a channel", async () => {
  const server = team(DAYS.slice(0, 1));
  const app = await show("tasks", server.network);
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Change days or time]");
  await app.press("role:button[Saturday]");
  await app.press("role:button[Sunday]");
  await app.press("role:button[Save]");
  await app.waitFor("text:Every weekday at 8:30 AM");
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Change days or time]");
  await app.press("role:dialog >> role:button[Pause]");
  await app.waitFor("role:radio[Paused 1]");
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Change where it goes]");
  await app.press("role:button[#sales 7 people]");
  await app.waitUntil(() => server.calls.length === 3);
  expect(server.calls.map(({ body }) => body)).toEqual([
    { schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5] }, status: "active" }, { status: "paused" }, { platform: "slack", channelId: "C1" },
  ]);
});

test("lets the creator choose who sees a task, and read what it does before it uses their own accounts", async () => {
  const server = team([task("sales", "Store sales", { visibility: "org" })]);
  const app = await show("tasks", server.network);
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Who can see it]");
  await app.waitFor("role:button[Save]");
  expect(app.enabled("role:button[Save]")).toBe(false);
  expect(app.count("id:check")).toBe(0);
  await app.press("role:radio[Only me]");
  expect(app.value("id:check")).toBe("Do Store sales");
  await app.press("role:button[Save]");
  await app.waitUntil(() => server.calls.length === 1);
  expect(server.calls[0]!.body).toEqual({ visibility: "personal", instruction: "Do Store sales" });
});

test("writes a new task", async () => {
  const server = team([]);
  const app = await show("tasks", server.network);
  await app.waitFor("text:No automations yet");
  await app.press("role:button[New automation] >> nth=0");
  await app.waitFor("id:title");
  expect(app.enabled("role:button[Create automation]")).toBe(false);
  await app.type("id:title", "Stock check");
  await app.type("id:instruction", "Tell me which products run out this week.");
  await app.press("id:repeats");
  await app.press("text:Every Monday");
  await app.press("role:button[Create automation]");
  await app.waitFor("id:title", { state: "gone" });
  await app.waitFor("text:Every Monday at 8:30 AM");
  expect(server.calls).toEqual([{ call: "POST reminders", body: {
    title: "Stock check", instruction: "Tell me which products run out this week.", schedule: { kind: "weekly", time: "08:30", weekdays: [1] }, platform: "slack",
  } }]);
});

test("keeps a dialog open with what was chosen when the server refuses, and says there why", async () => {
  const server = team(DAYS.slice(0, 1));
  const app = await show("tasks", server.network);
  server.refuses = "unknown";
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Change days or time]");
  // It names the task, and says the days and the time as they are chosen.
  await app.waitFor("role:dialog[Store sales] >> text:Every day at 8:30 AM");
  await app.press("role:button[Saturday]");
  await app.press("role:button[Sunday]");
  await app.press("role:button[Save]");
  await app.waitFor("role:dialog >> text:Couldn't save the change");
  expect(app.count("role:dialog >> text:Every weekday at 8:30 AM")).toBe(1);
  await app.press("role:button[Cancel]");
  await app.waitFor("role:dialog", { state: "gone" });
  expect(app.count("text:Couldn't save the change")).toBe(0);

  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Change where it goes]");
  await app.waitFor("role:button[#sales 7 people]");
  // Where it goes now has the check.
  expect([app.accessibility("role:button[Only me In your Slack chat with Setall]")!.selected, app.accessibility("role:button[#sales 7 people]")!.selected]).toEqual([true, false]);
  await app.press("role:button[#sales 7 people]");
  await app.waitFor("role:dialog >> text:Couldn't save the change");
  server.refuses = null;
  await app.press("role:button[#sales 7 people]");
  await app.waitFor("role:dialog", { state: "gone" });
  expect(server.calls.map(({ call }) => call)).toEqual(["PATCH sales", "PATCH sales", "PATCH sales"]);
});

test("keeps what was written of a new task until Setall has it", async () => {
  const server = team(DAYS.slice(0, 1));
  const app = await show("tasks", server.network);
  server.refuses = "unknown";
  await app.press("role:button[New automation]");
  await app.waitFor("id:title");
  // The first field has the keyboard, so Return does not press the way out.
  await app.keyboard.press("s");
  await app.keyboard.press("enter");
  expect(app.value("id:title")).toBe("s");
  await app.clear("id:title");
  await app.type("id:title", "Stock");
  await app.type("id:instruction", "Count the shelves");
  await app.press("role:button[Create automation]");
  await app.waitFor("text:Couldn't create the automation. Try again.");
  await app.keyboard.press("escape");
  await app.waitFor("id:title", { state: "gone" });
  await app.press("role:button[New automation]");
  await app.waitFor("id:title");
  expect([app.value("id:title"), app.value("id:instruction")]).toEqual(["Stock", "Count the shelves"]);
  expect(app.count("text:Couldn't create the automation. Try again.")).toBe(0);
  server.refuses = null;
  await app.press("role:button[Create automation]");
  await app.waitFor("id:title", { state: "gone" });
  await app.press("role:button[New automation]");
  await app.waitFor("id:title");
  expect([app.value("id:title"), app.value("id:instruction")]).toEqual(["", ""]);
  await app.type("id:title", "x".repeat(70));
  await app.waitFor("text:60 characters at most");
  expect(app.value("id:title")).toHaveLength(60);
});

test("takes no second press on a task that is being changed, and says that one was not deleted", async () => {
  const server = team(DAYS.slice(0, 1));
  const change = server.network[`PATCH ${ORG}/reminders/*`] as (request: Request) => object;
  const app = await show("tasks", { ...server.network, [`PATCH ${ORG}/reminders/*`]: (request: Request) => ({ ...change(request), delay: 1000 }) });
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Pause]");
  await app.wait(300);
  expect([app.enabled("role:button[Run now Store sales]"), app.enabled("role:button[More Store sales]")]).toEqual([false, false]);
  await app.waitFor("role:radio[Paused 1]");
  await app.waitUntil(() => app.enabled("role:button[More Store sales]"));
  server.refuses = "unknown";
  await app.press("role:button[More Store sales]");
  await app.press("role:menuitem[Delete]");
  await app.press("role:button[Delete]");
  await app.waitFor("id:task >> text:Couldn't delete the automation. Try again.");
});

test("goes through a row of the tasks with the Tab key, and opens its menu with Return", async () => {
  const app = await show("tasks", team(DAYS.slice(0, 1)).network);
  await app.waitFor("id:task-list");
  await app.type("id:find", "s");
  // The row, its Run now, and its menu.
  for (let stop = 0; stop < 3; stop++) await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("role:menuitem[Pause]");
});

test("keeps the name and the filters of a page over a list that scrolls, with a line only while it is under them", async () => {
  const many = Array.from({ length: 30 }, (_, index) => task(`t${index}`, `Task ${index}`));
  const app = await show("tasks", team(many).network);
  await app.waitFor("id:task-list");
  const top = app.layout("id:tasks >> id:find")!.y;
  expect(app.count("id:page-line")).toBe(0);
  await app.scroll("id:task-list", 600);
  await app.waitFor("id:page-line");
  expect(app.layout("id:tasks >> id:find")!.y).toBe(top);
  await app.scroll("id:task-list", -600);
  await app.waitFor("id:page-line", { state: "gone" });
});

test("adds a morning update at once, and after its service is connected", async () => {
  const server = team(DAYS.slice(0, 1), { services: [service("shopify", "Shopify", { active: 1 }), service("googleads", "Google Ads")] });
  const app = await show("tasks", {
    ...server.network,
    [`GET ${ORG}/connectors/googleads/accounts`]: () => ({ body: {
      service: { ...service("googleads", "Google Ads"), modes: ["oauth"], customFields: [], apiKeyFields: [], apiKeyLabel: "", apiKeyDescription: "" },
      accounts: server.services[1]!.accounts.active ? [{ id: "c", label: "Google Ads", status: "active", canManage: true, accessScope: "personal", sharedBy: null }] : [],
    } as unknown as ConnectorDetail }),
    [`POST ${ORG}/connectors/googleads/oauth*`]: () => {
      server.services = [server.services[0]!, service("googleads", "Google Ads", { active: 1 })];
      return { body: { connectionId: "c", authorizationUrl: "https://ads.test/sign-in" } };
    },
  });
  await app.press("role:button[Browse templates]");
  await app.waitFor("id:kinds");
  // The order of the design, without what this team cannot use.
  expect(app.texts().slice(app.texts().indexOf("Templates")).filter((text) => ["Store sales", "Ad spend", "Competitor prices"].includes(text))).toEqual(["Store sales", "Ad spend", "Competitor prices"]);
  expect(app.count("text:Added")).toBe(1);
  // Each says when it comes, before it is added.
  expect(inside(app, "id:kinds")).toContain("No tool needed · Every Monday at 8:30 AM");
  await app.press("role:button[Add Competitor prices]");
  await app.waitUntil(() => app.count("text:Added") === 2);
  await app.press("role:button[Connect Ad spend]");
  await app.waitUntil(() => app.count("text:Added") === 3, { timeout: 15_000 });
  expect(app.openedUrls()).toEqual(["https://ads.test/sign-in"]);
  expect(server.calls.map(({ body }) => [body!.title, body!.platform, (body!.schedule as { weekdays: number[] }).weekdays.length])).toEqual([["Competitor prices", "slack", 1], ["Ad spend", "slack", 7]]);
});

test("knows a morning update by what it asks for", () => {
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    for (const { id, services } of MORNING_UPDATES) expect(updateOf(updateRequest(id, "Google Ads", "report", locale))).toEqual({ id, service: services.length ? "Google Ads" : null });
  }
  expect(updateOf("Tell me which products run out this week.")).toBe(null);
});

test("shows a week with what ran and what will run", async () => {
  const hourly = task("hourly", "Queue check", { schedule: { kind: "interval", everyMinutes: 60 } });
  const past = { ...DAYS[0]!, runs: [{ id: "r", status: "delivered", reason: null, trigger: "schedule" as const, runAt: at(-1) }] };
  const server = team([past, hourly], { upcoming: [{ id: "sales", at: [at(1), at(2)] }, { id: "hourly", at: [10, 11, 12, 13, 14].map((hour) => at(1, hour, 0)) }] });
  const app = await show("tasks", server.network);
  await app.waitFor("id:task-list");
  await app.press("role:radio[Calendar]");
  await app.waitFor("id:week");
  await app.waitFor("text:Dec 28 – Jan 3, 2027");
  expect(app.texts("id:slot")).toEqual(["8:30 AMStore sales", "8:30 AMStore sales", "5 runsQueue check", "8:30 AMStore sales"]);
  expect(app.enabled("role:button[This week]")).toBe(false);
  await app.press("role:button[Next week]");
  await app.waitFor("text:Jan 4 – Jan 10, 2027");
  await app.press("role:radio[List]");
  await app.waitFor("id:task-list");
});

test("shows the next run of each task with a server that does not say what else a week has", async () => {
  const past = { ...DAYS[0]!, nextRunAt: at(1), runs: [{ id: "r", status: "delivered", reason: null, trigger: "schedule" as const, runAt: at(-1) }] };
  const paused = task("paused", "Queue check", { status: "paused", nextRunAt: null });
  const { network } = team([past, paused]);
  const list = network[`GET ${ORG}/reminders*`] as (request: Request) => { body: TaskList };
  const asked: string[] = [];
  const older = (request: Request) => { asked.push(new URL(request.url).search); return { body: { ...list(request).body, upcoming: undefined } }; };
  for (const device of [COMPUTER, PHONE]) {
    asked.length = 0;
    const app = await show("tasks", { ...network, [`GET ${ORG}/reminders*`]: older }, device);
    await app.waitFor("id:task-list");
    await app.press("role:radio[Calendar]");
    await app.waitFor("id:week");
    expect(app.texts("id:slot")).toEqual(["8:30 AMStore sales", "8:30 AMStore sales"]);
    expect(app.count("text:Only the next run of each automation is shown.")).toBe(1);
    await app.press("role:button[Next week]");
    await app.waitFor("text:Jan 4 – Jan 10, 2027");
    // It does not claim that nothing runs then.
    await app.waitUntil(() => !app.count("id:slot") && app.count("text:Only the next run of each automation is shown.") === 1);
    expect(app.count("text:Nothing runs this week.")).toBe(0);
    expect(asked.filter((query) => query.includes("from=") && query.includes("to=")).length).toBe(2);
  }
});

test("fits a phone, where templates have their own page", async () => {
  const app = await show("tasks", team(DAYS).network, PHONE);
  await app.waitFor("id:task-list");
  expect(app.count("role:button[Run now Store sales]")).toBe(0);
  await app.press("role:button[More Store sales]");
  await app.waitFor("role:button[Run now]");
  await app.press("role:button[Close]");
  await app.waitFor("role:button[Run now]", { state: "gone" });
  // A held finger gets the same sheet.
  await app.longPress("label:Store sales");
  await app.waitFor("role:button[Run now]");
  expect(app.count("role:menuitem")).toBe(0);
  // Also a small phone has room for the head of the sheet, and scrolls to its end.
  await app.setViewport(320, 568);
  expect(app.layout("role:button[Close]")!.y).toBeGreaterThan(0);
  await app.setViewport(390, 844);
  // The app does not have its conversation, so the console shows the task.
  await app.press("role:button[Open]");
  await app.waitUntil(() => app.openedUrls().length > 0);
  expect(app.openedUrls()).toEqual([`${SERVER}/reminders/sales?org=org`]);
  await app.press("role:button[Browse templates]");
  await app.waitFor("id:updates");
});

test("writes a new task on a phone in the panels that change it later, and has every filter in one row", async () => {
  const server = team([...DAYS.slice(0, 2), task("old", "Old launch", { status: "completed", nextRunAt: null })]);
  const app = await show("tasks", server.network, PHONE);
  await app.waitFor("id:task-list");
  // A few tasks need no search.
  expect([app.count("id:find"), app.count("id:show")]).toEqual([0, 0]);
  await app.press("text:Finished");
  await app.waitFor("text:Old launch");
  expect(app.count("text:Store sales")).toBe(0);
  await app.press("text:All");
  await app.press("role:button[New automation]");
  await app.type("id:title", "Stock check");
  await app.type("id:instruction", "Count the shelves");
  await app.press("id:time");
  await app.press("role:checkbox[Sunday]");
  await app.press("role:checkbox[Saturday]");
  await app.press("role:button[Save, 8:30 AM]");
  await app.waitFor("id:time >> text:Every weekday at 8:30 AM");
  await app.press("id:to");
  await app.waitFor("role:button[Telegram]");
  expect(app.accessibility("role:button[Slack]")?.selected).toBe(true);
  await app.press("role:button[Telegram]");
  await app.waitFor("id:to >> text:Telegram");
  await app.press("role:button[Create automation]");
  await app.waitUntil(() => server.calls.some(({ call }) => call.startsWith("POST")));
  expect(server.calls.find(({ call }) => call.startsWith("POST"))?.body).toEqual({ title: "Stock check", instruction: "Count the shelves", schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5] }, platform: "telegram" });
  server.items = Array.from({ length: 8 }, (_, index) => task(`t${index}`, `Task ${index}`));
  await app.clock!.runFor(31_000);
  await app.type("id:find", "Task 1");
  // It stays while it hides something, also when one task less would need none.
  server.items = server.items.slice(0, 7);
  await app.clock!.runFor(31_000);
  expect(app.value("id:find")).toBe("Task 1");
  await app.press("role:button[Clear]");
  await app.waitFor("id:find", { state: "gone" });
});

test("says when the tasks did not load, and tries again", async () => {
  let down = true;
  const { network } = team(DAYS.slice(0, 1));
  const list = network[`GET ${ORG}/reminders*`] as (request: Request) => unknown;
  const app = await show("tasks", { ...network, [`GET ${ORG}/reminders*`]: (request: Request) => down ? { status: 500 } : list(request) });
  await app.waitFor("role:button[Try again]");
  down = false;
  await app.press("role:button[Try again]");
  await app.waitFor("text:Store sales");
});

const EVENTS = [
  event("orders", "New orders", { createdAt: at(-10), deliveryChannel: "chat", deliveryPlatform: "slack", filterDescription: "Only orders over $500", lastRunAt: at(-1), lastRun: { status: "completed" }, source: { lastEventAt: at(-1) } }),
  event("prices", "Price watch", {
    createdAt: at(-40), status: "paused", source: { name: "Price watch", kind: "app", appTriggerId: "web.page_changed", appTriggerConfig: { url: "https://fernhill.example/prices?all", everyMinutes: 1440 }, lastCheckAt: at(0), lastError: "Page returned an error (HTTP 503)." },
  }),
  event("invoices", "Invoices", {
    createdAt: at(-50), createdBy: { id: "ben", name: "Ben Hall", image: null }, canManage: false, deliveryChannel: "slack_dm", lastRunAt: at(-1), lastRun: { status: "failed" }, lastError: "Event run timed out.",
    source: { name: "Gmail · shop@northshore.test", kind: "app", appTriggerId: "gmail.on_message_received", connectionId: "c1" },
  }),
];

test("lists what starts with an event among the tasks, the newest first, with what starts it, where it goes and what is wrong", async () => {
  const app = await show("tasks", team(DAYS.slice(0, 1), { events: EVENTS }).network);
  await app.waitFor("id:task-list");
  expect(app.count("id:task")).toBe(4);
  expect(inside(app, "id:task >> nth=0")).toContain(line("New orders", "Active", "When a webhook arrives", "Slack channel", "Last run: yesterday at 8:30 AM"));
  expect(inside(app, "id:task >> nth=1")).toContain("Store sales");
  expect(inside(app, "id:task >> nth=2")).toContain(line("Price watch", "Paused", "When fernhill.example changes, checked every 1 day", "Web chat", "Last check: today at 8:30 AM", "Could not read this page. (HTTP 503)"));
  expect(inside(app, "id:task >> nth=3")).toContain(line("Invoices", "Failing", "When Gmail gets a new email", "Slack DM", "Last run: yesterday at 8:30 AM", "Last run failed"));
  // Nobody can run one now. It opens in place, with the rest of what there is to know.
  expect(app.count("role:button[Run now New orders]")).toBe(0);
  await app.press("id:task-list >> role:button[New orders]");
  await app.waitFor("id:event-details");
  expect(inside(app, "id:event-details")).toBe(line("Do New orders", "Only orders over $500", "Event source: Shop", "Last event: yesterday at 8:30 AM"));
  expect(app.accessibility("id:task-list >> role:button[New orders]")!.expanded).toBe(true);
  await app.press("id:task-list >> role:button[New orders]");
  await app.waitFor("id:event-details", { state: "gone" });
  expect(app.openedUrls()).toEqual([]);
});

test("names every kind of event", async () => {
  const app_ = (name: string, changes: Partial<EventSource> = {}): Partial<EventSource> => ({ name, kind: "app", appTriggerId: "x.y", connectionId: "c", ...changes });
  const kinds: [Partial<Omit<EventAutomation, "source">> & { source: Partial<EventSource> }, string][] = [
    [{ source: { name: "#sales", kind: "slack_channel", slackChannelId: "C1" } }, line("Active", "When Slack #sales gets a message", "Web chat")],
    [{ source: { name: "all", kind: "slack_channel" } }, line("Active", "When any readable Slack channel gets a message", "Web chat")],
    [{ deliveryChannel: "chat", deliveryPlatform: "teams", source: { name: "Design", kind: "teams_channel" } }, line("Active", "When Teams Design gets a message", "Teams")],
    [{ deliveryChannel: "chat", deliveryPlatform: "whatsapp", source: app_("Linear · Northshore") }, line("Active", "When something new happens in Linear", "WhatsApp")],
    [{ source: app_("Linear · Northshore", { lastError: "The account is disconnected or access has changed." }) }, "Check the account connection and sharing. New events will run when access returns."],
    [{ source: app_("Linear · Northshore", { lastError: "Could not pause the app subscription." }) }, "The subscription could not be paused. Check the app connection."],
    [{ status: "paused", source: app_("Linear", { connectionId: null, missingSubscription: true }) }, "The account was disconnected or the creator left the team. Create the automation again in chat."],
    [{ status: "paused", source: app_("Linear", { missingSubscription: true }) }, "The account was reconnected. Check the account, then turn the automation on again."],
  ];
  const app = await show("tasks", team([], { events: kinds.map(([changes], index) => event(`e${index}`, `Event ${index}`, { ...changes, createdAt: at(-index) })) }).network);
  await app.waitFor("id:task-list");
  kinds.forEach(([, says], index) => expect(inside(app, `id:task >> nth=${index}`)).toContain(says));
});

test("filters and searches both kinds, and shows only those with a schedule in the calendar", async () => {
  const app = await show("tasks", team(DAYS, { events: EVENTS, upcoming: [{ id: "sales", at: [at(1)] }] }).network);
  await app.waitFor("id:task-list");
  const names = () => app.texts("id:task").map((text) => [...DAYS, ...EVENTS].find(({ title }) => text.includes(title))?.title);
  await app.press("role:radio[Paused 2]");
  expect(names()).toEqual(["Stock check", "Price watch"]);
  await app.press("id:trigger");
  await app.press("text:On an event");
  await app.waitFor("role:radio[All 3]");
  expect(names()).toEqual(["Price watch"]);
  // No event ends one for good.
  await app.press("role:radio[Finished 0]");
  await app.press("role:button[Clear filters]");
  await app.waitFor("role:radio[All 6]");
  for (const [words, found] of [["fernhill", ["Price watch"]], ["northshore.test", ["Invoices"]], ["ben", ["Ad spend", "Invoices"]], ["slack channel", ["New orders"]], ["do s", ["Stock check"]]] as const) {
    await app.clear("id:find");
    await app.type("id:find", words);
    expect([words, names()]).toEqual([words, [...found]]);
  }
  await app.press("role:radio[Calendar]");
  await app.waitFor("id:week >> text:Store sales");
  expect(["New orders", "Price watch", "Invoices"].filter((name) => app.count(`id:week >> text:${name}`))).toEqual([]);
});

test("pauses, resumes and deletes what starts with an event, and says at its row when the server refuses", async () => {
  const server = team([], { events: EVENTS });
  const app = await show("tasks", server.network);
  const pick = async (name: string, choice: string) => {
    await app.waitUntil(() => app.enabled(`role:button[More ${name}]`));
    await app.press(`role:button[More ${name}]`);
    await app.press(`role:menuitem[${choice}]`);
    // The menu is on its way out.
    await app.wait(300);
  };
  await pick("New orders", "Pause");
  await app.waitFor("role:radio[Active 1]");
  await pick("New orders", "Turn on again");
  await app.waitFor("role:radio[Active 2]");
  server.refuses = "not_found";
  await pick("New orders", "Pause");
  await app.waitFor("id:task >> nth=0 >> text:Couldn't save the change");
  server.refuses = "app_resume_unavailable";
  await pick("Price watch", "Turn on again");
  await app.waitFor("id:task >> nth=1 >> text:Could not read this page.");
  // One row speaks at a time.
  expect(app.count("text:Couldn't save the change")).toBe(0);
  await pick("Price watch", "Delete");
  await app.waitFor("text:This deletes the watch, its saved version and its run history.");
  await app.press("role:button[Delete]");
  await app.waitFor("id:task >> nth=1 >> text:Couldn't delete the automation. Try again.");
  server.refuses = null;
  await pick("Price watch", "Delete");
  await app.press("role:button[Cancel]");
  await app.wait(300);
  await pick("Price watch", "Delete");
  await app.press("role:button[Delete]");
  await app.waitFor("role:radio[All 2]");
  expect(server.calls).toEqual([
    { call: "PATCH event orders", body: { status: "paused" } }, { call: "PATCH event orders", body: { status: "active" } }, { call: "PATCH event orders", body: { status: "paused" } },
    { call: "PATCH event prices", body: { status: "active" } }, { call: "DELETE event prices" }, { call: "DELETE event prices" },
  ]);
  await pick("New orders", "Open the web console");
  expect(app.openedUrls()).toEqual([`${SERVER}/reminders?org=org`]);
  // The member may only read this one.
  expect(app.count("role:button[More Invoices]")).toBe(0);
  await app.rightClick("id:task-list >> role:button[Invoices]");
  await app.wait(300);
  expect(app.count("role:menuitem")).toBe(0);
});

test("takes no second press on what starts with an event while it changes", async () => {
  const { network } = team([], { events: EVENTS.slice(0, 1) });
  const change = network[`PATCH ${ORG}/event-triggers/handlers/*`] as (request: Request) => object;
  const app = await show("tasks", { ...network, [`PATCH ${ORG}/event-triggers/handlers/*`]: (request: Request) => ({ ...change(request), delay: 1000 }) });
  await app.press("role:button[More New orders]");
  await app.press("role:menuitem[Pause]");
  await app.wait(300);
  expect(app.enabled("role:button[More New orders]")).toBe(false);
  await app.waitFor("role:radio[Paused 1]");
  await app.waitUntil(() => app.enabled("role:button[More New orders]"));
});

test("opens what starts with an event with the keyboard, and then its menu", async () => {
  const app = await show("tasks", team([], { events: EVENTS.slice(0, 1) }).network);
  await app.waitFor("id:task-list");
  await app.type("id:find", "o");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("id:event-details");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("role:menuitem[Pause]");
});

test("has the same choices on a phone, in its sheet", async () => {
  const server = team([], { events: EVENTS });
  const app = await show("tasks", server.network, PHONE);
  await app.press("role:button[More New orders]");
  await app.waitFor("role:button[Open the web console]");
  await app.press("role:button[Pause]");
  await app.waitFor("role:radio[Paused 2]");
  // Of a teammate's there is nothing to choose, also for a held finger.
  await app.longPress("label:Invoices");
  await app.wait(300);
  expect([app.count("role:button[More Invoices]"), app.count("role:button[Close]")]).toEqual([0, 0]);
  await app.press("label:Invoices");
  await app.waitFor("id:event-details >> text:Event run timed out.");
});

test("shows one kind when the other did not load, says which, and reads that one again", async () => {
  const server = team(DAYS.slice(0, 1), { events: EVENTS });
  const down = { tasks: false, events: true };
  const [tasks, events] = [server.network[`GET ${ORG}/reminders*`] as (request: Request) => unknown, server.network[`GET ${ORG}/event-triggers`] as () => unknown];
  const network = { ...server.network, [`GET ${ORG}/reminders*`]: (request: Request) => down.tasks ? { status: 500 } : tasks(request), [`GET ${ORG}/event-triggers`]: () => down.events ? { status: 503 } : events() };
  const app = await show("tasks", network);
  await app.waitFor("id:missing >> text:Couldn't load automations that start on an event.");
  expect(app.count("id:task")).toBe(1);
  // What is not known is not counted.
  expect(app.count("role:radio[All]")).toBe(1);
  await app.type("id:find", "nothing like this");
  await app.waitFor("id:task-list", { state: "gone" });
  expect(app.count("text:No matching automations")).toBe(0);
  await app.clear("id:find");
  // The calendar has all that it shows.
  await app.press("role:radio[Calendar]");
  await app.waitFor("id:week");
  expect(app.count("id:missing")).toBe(0);
  await app.press("role:radio[List]");
  down.events = false;
  await app.press("id:missing >> role:button[Try again]");
  await app.waitFor("role:radio[All 4]");
  expect(app.count("id:missing")).toBe(0);
  // What was read before stays when the server goes away.
  down.events = true;
  await app.wait(31_000);
  expect([app.count("id:task"), app.count("id:missing")]).toEqual([4, 0]);

  Object.assign(down, { tasks: true, events: false });
  const other = await show("tasks", network, PHONE);
  await other.waitFor("id:missing >> text:Couldn't load automations that run on a schedule.");
  expect(other.count("id:task")).toBe(3);
  down.events = true;
  const neither = await show("tasks", network);
  await neither.waitFor("text:Couldn't load this");
  expect([neither.count("id:missing"), neither.count("text:No automations yet")]).toEqual([0, 0]);
  Object.assign(down, { tasks: false, events: false });
  await neither.press("role:button[Try again]");
  await neither.waitFor("role:radio[All 4]");
});

test("shows what is here while the other list takes longer than the page waits to ask again", async () => {
  const server = team(DAYS.slice(0, 1), { events: EVENTS });
  const [tasks, events] = [server.network[`GET ${ORG}/reminders*`] as (request: Request) => object, server.network[`GET ${ORG}/event-triggers`] as () => object];
  const app = await show("tasks", { ...server.network, [`GET ${ORG}/event-triggers`]: () => ({ ...events(), delay: 36_000 }) });
  await app.waitFor("id:task >> text:Store sales");
  expect([app.count("id:task"), app.count("id:skeleton"), app.count("id:missing")]).toEqual([1, 1, 0]);
  // Nobody knows yet that there is none.
  await app.type("id:find", "nothing like this");
  await app.waitFor("id:task-list", { state: "gone" });
  expect([app.count("text:No matching automations"), app.count("id:skeleton")]).toEqual([0, 1]);
  await app.clear("id:find");
  // The page has asked again meanwhile, and the first answer still counts.
  await app.wait(37_000);
  await app.waitFor("role:radio[All 4]");
  expect(app.count("id:skeleton")).toBe(0);

  const other = await show("tasks", { ...server.network, [`GET ${ORG}/reminders*`]: (request: Request) => ({ ...tasks(request), delay: 36_000 }) }, PHONE);
  await other.waitFor("text:New orders");
  expect(other.count("text:Store sales")).toBe(0);
  await other.wait(37_000);
  await other.waitFor("text:Store sales");
});

test("shows a change that the server took, and says so when the list does not come again after it", async () => {
  const server = team([DAYS[0]!, { ...DAYS[2]!, status: "active" }], { events: EVENTS });
  let down = false;
  const [tasks, events] = [server.network[`GET ${ORG}/reminders*`] as (request: Request) => object, server.network[`GET ${ORG}/event-triggers`] as () => object];
  const app = await show("tasks", { ...server.network, [`GET ${ORG}/reminders*`]: (request: Request) => down ? { status: 503 } : tasks(request), [`GET ${ORG}/event-triggers`]: () => down ? { status: 503 } : events() });
  const pick = async (name: string, choice: string) => {
    await app.waitUntil(() => app.enabled(`role:button[More ${name}]`));
    await app.press(`role:button[More ${name}]`);
    await app.press(`role:menuitem[${choice}]`);
    await app.wait(300);
  };
  const behind = "id:missing >> text:Your change is done, but the list didn't refresh.";
  await app.waitFor("role:radio[Active 4]");
  down = true;
  await pick("New orders", "Pause");
  await app.waitFor("role:radio[Active 3]");
  await app.waitFor(behind);
  // A later reading that fails takes nothing back.
  await app.wait(31_000);
  expect([app.count("role:radio[Active 3]"), app.count(behind)]).toEqual([1, 1]);
  await pick("New orders", "Turn on again");
  await app.waitFor("role:radio[Active 4]");
  await pick("Price watch", "Delete");
  await app.press("role:button[Delete]");
  await app.waitFor("role:radio[All 4]");
  expect(app.count("id:tasks >> text:Price watch")).toBe(0);
  await pick("Ad spend", "Pause");
  await app.waitFor("role:radio[Paused 1]");
  await app.press("role:button[Run now Store sales]");
  await app.waitFor("id:task >> text:Running now");
  await pick("Store sales", "Delete");
  await app.press("role:button[Delete]");
  await app.waitFor("role:radio[All 3]");
  // One line for both lists, which reads both.
  expect(app.count("id:missing")).toBe(1);
  await app.press("id:missing >> role:button[Try again]");
  await app.wait(300);
  expect(app.count(behind)).toBe(1);
  down = false;
  await app.press("id:missing >> role:button[Try again]");
  await app.waitFor("id:missing", { state: "gone" });
  expect(app.count("id:task")).toBe(3);
});

test("does not go back to what a list said before a change", async () => {
  const server = team([], { events: EVENTS.slice(0, 1) });
  const events = server.network[`GET ${ORG}/event-triggers`] as () => object;
  let delay = 0;
  const app = await show("tasks", { ...server.network, [`GET ${ORG}/event-triggers`]: () => ({ ...events(), delay }) });
  await app.waitFor("role:radio[Active 1]");
  // This reading began before the change, and its answer comes after that of the reading that follows the change.
  delay = 5_000;
  await app.wait(30_500);
  delay = 0;
  await app.press("role:button[More New orders]");
  await app.press("role:menuitem[Pause]");
  await app.waitFor("role:radio[Paused 1]");
  await app.wait(6_000);
  expect([app.count("role:radio[Paused 1]"), app.count("role:radio[Active 1]")]).toEqual([1, 0]);
});

test("shows only those with a schedule, without a word, with a server that has no events yet", async () => {
  const { network } = team(DAYS.slice(0, 1));
  const app = await show("tasks", { ...network, [`GET ${ORG}/event-triggers`]: { status: 404, body: "<!doctype html>" } });
  await app.waitFor("role:radio[All 1]");
  expect([app.count("id:task"), app.count("id:missing"), app.count("id:trigger")]).toEqual([1, 0, 0]);
  const none = await show("tasks", { ...team([]).network, [`GET ${ORG}/event-triggers`]: { status: 404 } });
  await none.waitFor("text:No automations yet");
});

test("leaves nothing of a team's automations behind when the member goes to another", async () => {
  let answer = () => {};
  let late: Promise<void> | null = null;
  const { network } = team(DAYS.slice(0, 1), { events: EVENTS });
  const events = network[`GET ${ORG}/event-triggers`] as () => object;
  const app = await show("tasks", {
    ...network, [`GET ${ORG}/event-triggers`]: async () => { const now = events(); await late; return now; },
    [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Northshore", role: "admin" }, { id: "two", name: "Blue Foods", role: "member" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
    [`POST ${SERVER}/api/auth/organization/set-active`]: { body: {} },
    [`GET ${SERVER}/api/orgs/two/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
    [`GET ${SERVER}/api/orgs/two/reminders*`]: { body: { items: [task("blue", "Blue report")], hasMore: false, targets: [{ platform: "web" }] } satisfies TaskList },
    [`GET ${SERVER}/api/orgs/two/event-triggers`]: { body: { items: [event("blue-orders", "Blue orders")] } satisfies EventList },
  });
  await app.waitFor("text:New orders");
  // The first team's answer is still on its way.
  late = new Promise((resolve) => { answer = resolve; });
  await app.wait(31_000);
  await app.press("id:team-pill");
  await app.press("role:menuitemradio[Blue Foods]");
  await app.waitFor("id:tasks", { state: "gone" });
  answer();
  await visit(app, "tasks");
  await app.waitFor("text:Blue orders");
  expect(app.count("id:task")).toBe(2);
  expect([...DAYS, ...EVENTS].filter(({ title }) => app.count(`id:tasks >> text:${title}`))).toEqual([]);
});

test("has room for its words in a wide and a narrow window and on a phone, in every language", async () => {
  const words = [["en", "Your account", "Automations"], ["zh-Hans-CN", "你的账号", "自动任务"], ["pt-BR", "Sua conta", "Automações"], ["de", "Ihr Konto", "Automatisierungen"]] as const;
  const devices = [COMPUTER, { ...COMPUTER, width: 680 }, { ...COMPUTER, platform: "windows", width: 680 }, { ...PHONE, width: 390, height: 844 }, { ...PHONE, width: 360, height: 700 }] as const;
  for (const device of devices) for (const [language, account, name] of words) {
    const about = [device.platform, device.width, language];
    const app = await open("./App.tsx", {
      storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" }, locale: language, localeSettings: { languages: [language] }, clock: { time: NOW }, ...device,
      network: { [`GET ${ORG}/activity`]: { body: { waiting: [] } satisfies Waiting }, ...team(DAYS, { events: EVENTS }).network } as never,
    });
    await app.waitFor("id:ask");
    const computer = app.count("id:sidebar") > 0;
    if (computer) await app.press("id:nav-tasks");
    else { await app.press(`role:button[${account}]`); await app.press(`id:account-panel >> role:button[${name}]`); }
    await app.waitFor("id:task-list");
    // One line each, and nothing over the edge of the page.
    expect([...about, app.layout(`role:header[${name}]`)!.height]).toEqual([...about, computer ? 32 : 36]);
    const { x, width } = app.layout("id:tasks")!;
    for (const what of ["id:tasks >> role:button", ...computer ? ["id:tasks >> role:radio", "id:trigger"] : []]) for (let nth = 0; nth < app.count(what); nth++) {
      const box = app.layout(`${what} >> nth=${nth}`)!;
      expect([...about, what, nth, box.x >= x + 16, box.x + box.width <= x + width - 16]).toEqual([...about, what, nth, true, true]);
      if (what.endsWith("radio")) expect([...about, what, nth, box.height]).toEqual([...about, what, nth, 32]);
    }
    if (computer) expect([...about, app.layout("id:trigger")!.height, app.layout(`id:nav-tasks >> text:${name}`)!.height]).toEqual([...about, 36, 20]);
  }
}, 60_000);

const waits = (id: string, kind: WaitingItem["kind"], title: string, changes: Partial<WaitingItem> = {}): WaitingItem =>
  ({ id, kind, source: kind === "run" ? "task" : kind === "question" ? "goal" : "web", title, at: at(0), url: null, href: null, room: null, question: null, run: null, ...changes });
const run = (id: string, title: string, taskId: string, status: string, reason: string | null = null) =>
  waits(id, "run", title, { href: `/reminders/${taskId}?tab=runs&run=${id}`, run: { status, taskOutcome: null, reason } });

test("shows what waits for the member, and leads to where it is handled", async () => {
  const app = await show("activity", {
    ...team([], { jobs: [job("throw", "Reorders", task("reorders", "Reorders"))] }).network,
    [`GET ${ORG}/activity`]: { body: { waiting: [
      waits("a1", "approval", "The grey throw runs out in 3 days. Ask Mia to reorder it?", { href: "/chat?job=throw" }),
      waits("a2", "approval", "Post the weekly numbers?", { source: "slack", room: "sales", url: "https://slack.test/m" }),
      waits("q1", "question", "Find a new supplier", { question: "Is 14 days too long?", href: "/goals/g1" }),
    ] } satisfies Waiting },
    [`PATCH ${ORG}/activity`]: { body: { ok: true } },
  });
  await app.waitFor("text:Waiting for your approval");
  expect(app.texts("id:waiting")).toEqual([
    line("The grey throw runs out in 3 days. Ask Mia to reorder it?", "Web chat", "Open chat"), line("Post the weekly numbers?", "Slack #sales", "Open Slack"), line("Is 14 days too long?", "Find a new supplier", "Answer"),
  ]);
  await app.press("text:Open Slack");
  await app.press("text:Answer");
  expect(app.openedUrls()).toEqual(["https://slack.test/m", `${SERVER}/goals/g1?org=org`]);
  expect(app.count("text:Automations that did not finish")).toBe(0);
  await app.press("text:Open chat");
  await app.waitUntil(() => app.accessibility("id:job-throw")?.selected === true);
});

test("says why a task did not finish, puts it away and takes it back, and has a sign-in renewed", async () => {
  const ads = task("ads", "Ad spend", { instruction: updateRequest("ads", "Google Ads", "message", "en") });
  const server = team([ads, task("sales", "Store sales")], { services: [service("googleads", "Google Ads", { expired: 1 })] });
  let waiting = [run("r1", "Ad spend", "ads", "failed"), run("r2", "Store sales", "sales", "missed"), run("r3", "Stock check", "stock", "failed", "channel_not_connected")];
  const all = waiting;
  const changes: unknown[] = [];
  const account = (status: string) => ({ id: "c", label: "ads@shop.test", status, canManage: true, accessScope: "personal", sharedBy: null });
  let status = "expired";
  const app = await show("activity", {
    ...server.network,
    [`GET ${ORG}/activity`]: () => ({ body: { waiting } satisfies Waiting }),
    [`PATCH ${ORG}/activity`]: (request: Request) => {
      const { id, change } = bodyOf(request);
      changes.push([id, change]);
      if (change === "dismiss") waiting = waiting.filter((item) => item.id !== id);
      if (change === "undo") waiting = all;
      return { body: { ok: true } };
    },
    [`GET ${ORG}/connectors/googleads/accounts`]: () => ({ body: { service: { ...service("googleads", "Google Ads"), modes: ["oauth"], customFields: [], apiKeyFields: [], apiKeyLabel: "", apiKeyDescription: "" }, accounts: [account(status)] } as unknown as ConnectorDetail }),
    [`POST ${ORG}/connectors/googleads/oauth*`]: () => { status = "active"; return { body: { connectionId: "c", authorizationUrl: "https://ads.test/sign-in" } }; },
  });
  await app.waitFor("text:Google Ads sign-in expired, today at 8:30 AM");
  await app.waitFor("text:Today at 8:30 AM. Setall was offline at that time.");
  await app.press("role:button[Reconnect Stock check]");
  await app.waitFor("id:chat-apps");
  await visit(app, "activity");
  await app.press("role:button[Dismiss Store sales]");
  await app.waitFor("text:Dismissed: Store sales");
  await app.waitUntil(() => app.count("id:waiting") === 2);
  await app.press("role:button[Undo]");
  await app.waitUntil(() => app.count("id:waiting") === 3);
  // The one account signs in again at once, and the item is handled when it has.
  await app.press("role:button[Reconnect Ad spend]");
  await app.waitUntil(() => app.count("id:waiting") === 2, { timeout: 15_000 });
  expect(app.openedUrls()).toEqual(["https://ads.test/sign-in"]);
  expect(changes).toEqual([["r2", "dismiss"], ["r2", "undo"], ["r1", "dismiss"]]);
});

test("shows only a decision that is made here as a solid button", async () => {
  const app = await show("activity", {
    ...team([]).network,
    [`GET ${ORG}/activity`]: { body: { waiting: [waits("a2", "approval", "Post the weekly numbers?", { source: "slack", room: "sales", url: "https://slack.test/m" })], openRequests: 1 } satisfies Waiting },
    [`GET ${ORG}/activity/requests`]: { body: { received: [{ docId: "plan", memberId: "ben", title: "Q3 plan", name: "Ben", state: "open", at: at(0) }] } satisfies DocRequests },
  }, { ...COMPUTER, colorScheme: "light" });
  await app.waitFor("role:button[Allow viewing Q3 plan]");
  const fill = (button: string) => app.viewStyle(`role:button[${button}]`)!.backgroundColor;
  expect(fill("Allow viewing Q3 plan")).toBe("#1029d6ff");
  expect(fill("Open Slack Post the weekly numbers?")).not.toBe(fill("Allow viewing Q3 plan"));
});

test("lets the member answer who may read a doc", async () => {
  const ask = { docId: "plan", memberId: "ben", title: "Q3 plan", name: "Ben", state: "open", at: at(0) };
  let open = true;
  const answers: DocRequestReply["state"][] = ["owner", "allowed"];
  const app = await show("activity", {
    ...team([]).network,
    [`GET ${ORG}/activity`]: () => ({ body: { waiting: [], openRequests: open ? 1 : 0 } satisfies Waiting }),
    [`GET ${ORG}/activity/requests`]: () => ({ body: { received: open ? [ask] : [] } satisfies DocRequests }),
    [`POST ${SERVER}/eve/v1/doc-access/decision`]: () => { const state = answers.shift()!; open = state !== "allowed"; return { body: { state } satisfies DocRequestReply }; },
  });
  await app.waitFor("text:Ben wants to see this document");
  await app.press("role:button[Allow viewing Q3 plan]");
  await app.waitFor("role:alert");
  await app.press("role:button[Allow viewing Q3 plan]");
  await app.waitFor("text:Nothing is waiting for you");
});

test("lists goals, and opens one in the browser", async () => {
  const goal = (id: string, title: string, changes: Partial<Goal> = {}): Goal => ({ id, title, state: "active", mine: true, owner: { name: "Ann Lee" }, steps: { done: 1, total: 3 }, nextCheckAt: at(1), endedAt: null, ...changes });
  const app = await show("goals", {
    ...team([]).network,
    [`GET ${ORG}/goals`]: { body: { goals: [
      goal("g1", "Find a new supplier"), goal("g2", "Fill the launch week", { state: "waiting", waitingFor: "Which day suits you?" }), goal("g3", "Clean the CRM", { state: "done", mine: false, owner: { name: "Ben" }, endedAt: at(-1) }),
    ] } satisfies GoalList },
  });
  await app.waitFor("text:Find a new supplier");
  expect(app.texts("id:goal")).toEqual([
    line("Find a new supplier", "In progress", "1 of 3 steps done", "Next check tomorrow, 8:30 AM"), line("Fill the launch week", "Waiting for you", "1 of 3 steps done", "Which day suits you?"),
    line("Clean the CRM", "Done", "Ben’s goal", "1 of 3 steps done", "Ended yesterday, 8:30 AM"),
  ]);
  await app.press("text:Find a new supplier");
  expect(app.openedUrls()).toEqual([`${SERVER}/goals/g1?org=org`]);
});

const QR = "data:image/png;base64,iVBORw0KGgo=";
/** What a team's server says, but for these answers. The first address that fits a request answers it. */
const over = (server: ReturnType<typeof team>, answers: Network): Network => ({ ...answers, ...server.network, ...answers });

test("waits for one chat app beside another, stops when the member cancels, and copies a code in place", async () => {
  const expiresAt = new Date(NOW.getTime() + 600_000).toISOString();
  const app = await show("apps", over(team([]), {
    [`GET ${ORG}/channels/teams`]: { body: { configured: true, connected: false, installed: false, canManage: true, chatUrl: null } },
    [`GET ${ORG}/channels/whatsapp`]: { body: { available: true, linked: false, openUrl: null, pendingUntil: expiresAt } },
    [`POST ${ORG}/channels/whatsapp?from=app`]: { body: { link: "https://wa.me/15550100?text=code", qrImage: QR, expiresAt } },
    [`GET ${ORG}/channels/imessage`]: { body: { available: true, linked: false, handle: null, openUrl: null, pendingUntil: expiresAt } },
    [`POST ${ORG}/channels/imessage?from=app`]: { body: { code: "IMSG-0123-4567-89AB-CDEF", expiresAt } },
  }));
  await app.press("role:button[Connect WhatsApp]");
  await app.waitFor("role:button[Open WhatsApp]");
  await app.press("role:button[Connect Microsoft Teams]");
  await app.waitFor("role:button[Open it again Microsoft Teams]");
  // The phone may be scanning it.
  expect(app.count("role:button[Open WhatsApp]")).toBe(1);
  await app.press("role:button[Cancel WhatsApp]");
  await app.waitFor("role:button[Connect WhatsApp]");
  expect(app.count("role:button[Open it again Microsoft Teams]")).toBe(1);

  await app.press("role:button[Connect iMessage]");
  await app.press("role:button[Copy code]");
  await app.waitFor("role:button[Copied]");
  expect(app.clipboard()).toBe("IMSG-0123-4567-89AB-CDEF");
  await app.wait(2_000);
  await app.waitFor("role:button[Copy code]");
});

test("says which way it failed when a chat app stays connected", async () => {
  const app = await show("apps", over(team([]), {
    [`GET ${ORG}/channels/telegram`]: { body: { available: true, linked: true, openUrl: "https://t.me/SetallBot", pendingUntil: null } },
    [`DELETE ${ORG}/channels/telegram`]: { status: 500, body: {} },
  }));
  await app.press("role:button[Disconnect Telegram]");
  await app.waitFor("text:Setall stops answering you there, and results of your automations no longer arrive there.");
  await app.press("role:alertdialog >> role:button[Disconnect]");
  await app.waitFor("id:telegram >> text:Couldn't disconnect Telegram. Try again.");
  expect(app.count("id:telegram >> text:Connected")).toBe(1);
});

test("opens the channels at once, reads them again after a failure, and keeps what was chosen when Slack refuses", async () => {
  let reads = 0;
  const joined: unknown[] = [];
  const list = { missingScope: false, channels: [{ id: "C1", name: "general", isMember: true, isExternal: false, people: 7 }, { id: "C2", name: "sales", isMember: false, isExternal: false, people: 3 }, { id: "C3", name: "support", isMember: false, isExternal: false, people: 3 }] } satisfies SlackChannels;
  const app = await show("apps", over(team([]), {
    [`GET ${ORG}/channels/slack/join`]: () => ++reads === 1 ? { status: 500, body: {}, delay: 1_500 } : { body: list },
    [`POST ${ORG}/channels/slack/join`]: (request: Request) => { joined.push(bodyOf(request)); return joined.length === 1 ? { status: 500, body: {} } : { body: { joined: ["C2", "C3"], alreadyIn: [], failed: [], missingScope: false } }; },
  }));
  await app.press("role:button[Manage Slack]");
  await app.press("role:button[Choose channels]");
  await app.waitFor("id:channels >> id:skeleton");
  await app.wait(1_600);
  await app.press("id:channels >> role:button[Try again]");
  await app.waitFor("text:#sales");
  expect(app.enabled("role:button[Add to channels]")).toBe(false);
  // Every name begins at the same place.
  expect(app.layout("text:#general")!.x).toBe(app.layout("text:#sales")!.x);
  await app.press("role:checkbox[#sales]");
  await app.press("role:checkbox[#support]");
  await app.press("role:button[Add to 2 channels]");
  await app.waitFor("id:channels >> text:Slack didn't accept every channel. Try again.");
  await app.press("role:button[Add to 2 channels]");
  await app.waitFor("id:channels", { state: "gone" });
  expect(joined).toEqual([{ channelIds: ["C2", "C3"] }, { channelIds: ["C2", "C3"] }]);
});

test("asks in the same dialog before it removes a tool added by hand, and says there when that fails", async () => {
  let refuses = true;
  let servers = [{ id: "erp", name: "Stock", url: "https://mcp.shop.test/sse", auth: { type: "none" } }];
  const app = await show("tools", over(team([]), {
    [`GET ${ORG}/browser-sign-ins`]: { body: { offered: true, available: true, signIns: [] } },
    [`GET ${ORG}/custom-apis`]: { body: { canManage: true, apis: [] } },
    [`GET ${ORG}/mcp-servers`]: () => ({ body: { canManage: true, servers } }),
    [`DELETE ${ORG}/mcp-servers/erp`]: () => { if (refuses) return { status: 500, body: {} }; servers = []; return { body: {} }; },
  }));
  await app.press("id:mcp-erp");
  await app.waitFor("id:added");
  const before = app.layout("role:button[Remove]")!;
  await app.press("role:button[Remove]");
  await app.waitFor("text:Remove Stock?");
  // One window at a time, and a second press at the same place removes nothing.
  expect([app.count("role:alertdialog"), app.count("role:dialog")]).toEqual([0, 1]);
  const after = app.layout("role:button[Remove]")!;
  expect(after.x).toBeGreaterThan(before.x + before.width);
  await app.press("role:button[Remove]");
  await app.waitFor("id:added >> text:Couldn't remove Stock. Try again.");
  refuses = false;
  await app.press("role:button[Remove]");
  await app.waitFor("id:added", { state: "gone" });
  await app.waitFor("id:mcp-erp", { state: "gone" });
});

test("comes back from a service to the same place among the integrations", async () => {
  const app = await show("tools", over(team([], { services: [service("shopify", "Shopify", { active: 1 }), service("gmail", "Gmail"), service("googleads", "Google Ads")] }), {
    [`GET ${ORG}/connectors/gmail/accounts`]: { body: { canManage: true, service: { ...service("gmail", "Gmail"), modes: ["oauth"], customFields: [], apiKeyFields: [], apiKeyLabel: "", apiKeyDescription: "" }, accounts: [] } as unknown as ConnectorDetail },
  }));
  await app.type("id:tool-search", "gm");
  await app.waitFor("id:service-shopify", { state: "gone" });
  await app.press("id:service-gmail");
  await app.press("id:service >> role:button[Integrations]");
  await app.waitFor("id:tools");
  expect([app.value("id:tool-search"), app.count("id:service-shopify"), app.count("id:service-gmail")]).toEqual(["gm", 0, 1]);
});
