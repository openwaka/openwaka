import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Job, JobChange, JobList, JobMatch, JobSearch, MemberContext, ScheduledTask, TaskList } from "../../packages/protocol/src/api";

// Headless only: the platforms' test hosts have no size of their own to change.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;
const PHONE = { platform: "ios" } as const;
type Network = Exclude<NonNullable<NonNullable<Parameters<typeof open>[1]>["network"]>, string>;
type Request = { url: string; body?: string | null };

const BEN = { name: "Ben Ode", image: null };
const talk = (id: string, title: string, changes: Partial<Job> = {}): Job =>
  ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, cancels: 0, reply: null, news: null, problem: null, conversation: true, pinnedAt: null, archivedAt: null, ...changes });
/** A scheduled task that the member has never talked about. */
const silent = (id: string, title: string, changes: Partial<Job> = {}): Job => {
  const { conversation: _, ...job } = talk(id, title, changes);
  return { ...job, task: { id: `task-${id}`, status: "active", visibility: changes.from ? "org" : "personal", canManage: !changes.from, schedule: { kind: "weekly", time: "09:00", weekdays: [1] }, channel: "slack", room: null } };
};

/** A server that keeps the conversations as the member wants them. `refuses` has it take no change, and `slow` holds its answers back. */
function keeper(jobs: Job[], find: (words: string) => JobMatch[] | null | Promise<JobMatch[] | null> = () => []) {
  const server = { jobs, changes: [] as [string, JobChange][], reads: [] as string[], searches: [] as string[], refuses: false, slow: null as Promise<void> | null };
  let clock = Date.parse("2026-12-21T08:00:00Z");
  const listed = (archived: boolean): JobList => {
    const of = server.jobs.filter((job) => Boolean(job.archivedAt) === archived);
    return archived ? { mine: of, team: [] } : { mine: of.filter(({ from }) => !from), team: of.filter(({ from }) => from) };
  };
  const network = {
    [`GET ${SERVER}/api/me/context*`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "member" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
    [`GET ${ORG}/jobs`]: () => { server.reads.push("list"); return { body: listed(false) }; },
    [`GET ${ORG}/jobs?archived=1`]: () => { server.reads.push("archived"); return { body: listed(true) }; },
    [`POST ${ORG}/jobs/search`]: async ({ body }: Request) => {
      const { q: words } = JSON.parse(body!) as { q: string };
      server.searches.push(words);
      const items = await find(words);
      return items ? { body: { items } satisfies JobSearch } : { status: 503 };
    },
    [`PATCH ${ORG}/jobs/*`]: async ({ url, body }: Request) => {
      const id = new URL(url).pathname.split("/").at(-1)!, change = JSON.parse(body!) as JobChange;
      server.changes.push([id, change]);
      const at = new Date(clock += 60_000).toISOString();
      await server.slow;
      if (server.refuses) return { status: 503 };
      server.jobs = server.jobs.map((job) => job.id !== id ? job : {
        ...job, ...(change.title !== undefined && { title: change.title }),
        ...(change.pinned !== undefined && { pinnedAt: change.pinned ? at : null }), ...(change.archived !== undefined && { archivedAt: change.archived ? at : null }),
      });
      return { body: server.jobs.find((job) => job.id === id)! };
    },
    [`DELETE ${ORG}/jobs/*`]: ({ url }: Request) => { server.jobs = server.jobs.filter(({ id }) => id !== new URL(url).pathname.split("/").at(-1)); return { body: {} }; },
    [`GET ${SERVER}/eve/v1/web*`]: ({ url }: Request) => {
      const id = new URL(url).searchParams.get("conversation") ?? "chat";
      return { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: `This is ${id}.` }] }], pending: [], handled: ["hello"] } satisfies ChatHistory };
    },
  } as Network;
  return Object.assign(server, { network });
}

async function start(network: Network, device: object = COMPUTER) {
  const app = await open("./App.tsx", { ...device, storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" }, localeSettings: { languages: ["en"] }, network });
  await app.waitFor("id:ask");
  return app;
}
/** The conversations in the order in which they stand. */
const order = (app: App, ...ids: string[]) => ids.filter((id) => app.count(`id:job-${id}`)).sort((one, other) => app.layout(`id:job-${one}`)!.y - app.layout(`id:job-${other}`)!.y);
/** Opens the menu of a row behind its button, reads it and picks one of its items. */
async function pick(app: App, title: string, item: string) {
  await app.press(`role:button[More for “${title}”]`);
  await app.waitFor(`role:menuitem[${item}]`);
  await app.press(`role:menuitem[${item}]`);
}
const offers = (app: App) => ["Rename", "Pin", "Unpin", "Archive", "Unarchive", "Delete", "Delete conversation"].filter((name) => app.count(`role:menuitem[${name}]`));

test("renames a conversation at once, and takes the old name back when the server refuses", async () => {
  const server = keeper([talk("plan", "Weekly plan"), talk("stock", "Stock check")]);
  const app = await start(server.network);
  await app.waitFor("id:job-plan");
  await pick(app, "Weekly plan", "Rename");
  await app.waitFor("id:job-name");
  expect(app.value("id:job-name")).toBe("Weekly plan");
  await app.clear("id:job-name");
  expect(app.enabled("role:button[Save]")).toBe(false);
  await app.type("id:job-name", "  Plan for the team ");
  await app.press("role:button[Save]");
  await app.waitFor("id:job-plan >> text:Plan for the team");
  await app.waitFor("id:job-name", { state: "gone" });
  expect(server.changes).toEqual([["plan", { title: "Plan for the team" }]]);

  // The new name shows while the server thinks, and Enter saves too.
  let answer = () => {};
  server.slow = new Promise((resolve) => { answer = resolve; });
  server.refuses = true;
  await app.rightClick("id:job-stock");
  await app.press("role:menuitem[Rename]");
  await app.waitFor("id:job-name");
  await app.clear("id:job-name");
  await app.type("id:job-name", "Shelves");
  await app.submit("id:job-name");
  await app.waitFor("id:job-stock >> text:Shelves");
  answer();
  await app.waitFor("id:job-stock >> text:Stock check");
  await app.waitFor("role:alert >> text:Couldn't save the change");

  // The same name again is no change.
  await pick(app, "Stock check", "Rename");
  await app.waitFor("id:job-name");
  await app.press("role:button[Save]");
  await app.waitFor("id:job-name", { state: "gone" });
  expect(server.changes).toHaveLength(2);
});

test("keeps pinned conversations at the top under a label of their own, the latest pinned first", async () => {
  const server = keeper([talk("a", "First"), talk("b", "Second"), talk("c", "Third", { pinnedAt: "2026-12-20T09:00:00Z" }), talk("ads", "Ad spend", { from: BEN })]);
  const app = await start(server.network);
  await app.waitFor("text:Pinned");
  expect(order(app, "a", "b", "c", "ads")).toEqual(["c", "a", "b", "ads"]);
  await pick(app, "Second", "Pin");
  await app.waitUntil(() => order(app, "a", "b", "c", "ads").join() === "b,c,a,ads");
  // A teammate's that the member talks about can be pinned too. The keyboard counts the rows as they stand.
  await pick(app, "Ad spend", "Pin");
  await app.waitUntil(() => order(app, "a", "b", "c", "ads").join() === "ads,b,c,a");
  await app.keyboard.press("mod+2");
  await app.waitFor("text:This is ads.");
  await app.waitUntil(() => server.jobs.filter(({ pinnedAt }) => pinnedAt).length === 3);
  for (const title of ["Ad spend", "Second", "Third"]) await pick(app, title, "Unpin");
  await app.waitFor("text:Pinned", { state: "gone" });
  expect(order(app, "a", "b", "c", "ads")).toEqual(["a", "b", "c", "ads"]);

  await app.waitUntil(() => server.jobs.every(({ pinnedAt }) => !pinnedAt));
  server.refuses = true;
  await pick(app, "First", "Pin");
  await app.waitFor("role:alert >> text:Couldn't save the change");
  expect(app.count("text:Pinned")).toBe(0);
});

test("archives a conversation at once with a way back, and keeps the archive at the end of the list", async () => {
  const server = keeper([talk("plan", "Weekly plan"), talk("stock", "Stock check"), talk("old", "Old idea", { archivedAt: "2026-12-19T08:00:00Z" })]);
  const app = await start(server.network);
  await app.press("id:job-plan");
  await app.waitFor("text:This is plan.");
  await app.waitFor("id:archived");
  expect(app.count("id:job-old")).toBe(0);
  await pick(app, "Weekly plan", "Archive");
  // Its page goes with it.
  await app.waitFor("text:This is chat.");
  await app.waitFor("role:alert >> text:Archived “Weekly plan”");
  expect(app.count("id:job-plan")).toBe(0);
  await app.press("role:alert >> role:button[Undo]");
  await app.waitFor("id:job-plan");
  await app.waitUntil(() => server.changes.length === 2);
  expect(server.changes).toEqual([["plan", { archived: true }], ["plan", { archived: false }]]);

  await pick(app, "Stock check", "Archive");
  await app.waitFor("id:job-stock", { state: "gone" });
  await app.press("role:button[Archived]");
  await app.waitFor("id:job-old");
  expect(order(app, "plan", "stock", "old")[0]).toBe("plan");
  // It opens as before, and only there it can come back.
  await app.press("id:job-old");
  await app.waitFor("text:This is old.");
  await app.rightClick("id:job-old");
  await app.waitFor("role:menuitem[Unarchive]");
  expect(offers(app)).toEqual(["Rename", "Unarchive", "Delete"]);
  await app.press("role:menuitem[Unarchive]");
  await app.waitUntil(() => app.layout("id:job-old")!.y < app.layout("id:archived")!.y);
  await app.waitUntil(() => server.jobs.find(({ id }) => id === "old")?.archivedAt === null);

  server.refuses = true;
  await pick(app, "Weekly plan", "Archive");
  await app.waitFor("role:alert >> text:Couldn't save the change");
  await app.waitFor("id:job-plan");
});

/** A conversation with a task at work, which the member archived. The server also takes changes to the task, and lists it. */
function withTask() {
  const report = talk("report", "Weekly report", { archivedAt: "2026-12-19T08:00:00Z", task: { id: "task", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "09:00", weekdays: [1] }, channel: "slack", room: "sales" } });
  const server = keeper([talk("plan", "Weekly plan"), report]);
  const asked: unknown[] = [];
  const now = () => server.jobs.find(({ id }) => id === "report")!;
  const network = {
    ...server.network,
    [`GET ${ORG}/reminders*`]: () => {
      const { status, visibility, schedule, channel } = now().task!;
      const item = { id: "task", title: "Weekly report", instruction: "Sum up the week", status, visibility, canManage: true, schedule, channel, timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone, chatId: "C1", chatType: "group", mine: true, createdBy: { id: "ann", name: "Ann Lee", image: null }, createdAt: "2026-12-01T08:00:00Z", nextRunAt: null, runs: [] } satisfies ScheduledTask;
      return { body: { items: [item], hasMore: false, targets: [{ platform: "web" }] } satisfies TaskList };
    },
    [`PATCH ${ORG}/reminders/task`]: ({ body }: Request) => {
      const change = JSON.parse(body!) as Partial<NonNullable<Job["task"]>>;
      asked.push(change);
      if (server.refuses) return { status: 503 };
      server.jobs = server.jobs.map((job) => job.id !== "report" ? job : { ...job, ...(change.status && { state: change.status === "paused" ? "paused" as const : "idle" as const }), task: { ...job.task!, ...change } });
      return { body: {} };
    },
    // The server knows the task alone under its own ID, without the conversation.
    [`GET ${ORG}/jobs/task`]: () => ({ body: { ...now(), id: "task", conversation: undefined, archivedAt: null, results: [] } }),
  } as Network;
  return Object.assign(server, { asked, network });
}

test("pauses, resumes and moves the task of an archived conversation, and shows each at once", async () => {
  const server = withTask();
  const app = await start(server.network);
  await app.press("role:button[Archived]");
  await app.press("id:job-report");
  await app.waitFor("text:This is report.");
  await app.waitFor("id:schedule >> text:Every Monday at 9:00 AM, #sales");
  const choose = async (item: string) => {
    await app.press("id:bar");
    await app.press(`role:menuitem[${item}]`);
    // The menu fades out, and the next one opens in its place.
    await app.waitFor("role:menuitem[Rename]", { state: "gone" });
  };
  await choose("Pause");
  await app.waitFor("id:schedule >> text:Paused: Every Monday at 9:00 AM, #sales");
  await app.waitUntil(() => server.asked.length === 1);
  await choose("Turn on again");
  await app.waitFor("id:schedule >> text:Every Monday at 9:00 AM, #sales");
  await app.waitUntil(() => server.asked.length === 2);
  await choose("When it runs");
  await app.press("role:dialog >> role:button[Tuesday]");
  await app.press("role:dialog >> role:button[/^Save/]");
  await app.waitFor("role:dialog", { state: "gone" });
  await app.waitFor("id:schedule >> text:Every Mon, Tue at 9:00 AM, #sales");
  expect(server.asked).toEqual([{ status: "paused" }, { status: "active" }, { schedule: { kind: "weekly", time: "09:00", weekdays: [1, 2] } }]);

  // A refusal takes it back.
  server.refuses = true;
  await choose("Pause");
  await app.waitUntil(() => server.asked.length === 4);
  await app.waitFor("id:schedule >> text:Every Mon, Tue at 9:00 AM, #sales");

  // A change on the page of all tasks is there too.
  server.refuses = false;
  await app.press("id:nav-tasks");
  await app.press("role:button[More Weekly report]");
  await app.press("role:menuitem[Pause]");
  await app.waitUntil(() => server.asked.length === 5);
  await app.press("id:job-report");
  await app.waitFor("id:schedule >> text:Paused: Every Mon, Tue at 9:00 AM, #sales");
});

test("opens the archived conversation of a scheduled task, also when the archive could not be read before", async () => {
  const server = withTask();
  let down = true;
  const app = await start({ ...server.network, [`GET ${ORG}/jobs?archived=1`]: () => {
    server.reads.push("archived");
    return down ? { status: 503 } : { body: { mine: server.jobs.filter(({ archivedAt }) => archivedAt), team: [] } satisfies JobList };
  } } as Network);
  await app.waitUntil(() => server.reads.includes("archived"));
  expect(app.count("id:archived")).toBe(0);
  down = false;
  await app.press("id:nav-tasks");
  await app.press("id:tasks >> text:Weekly report");
  await app.waitFor("text:This is report.");
  expect(app.count("text:This is task.")).toBe(0);
  // Its channel has its name now.
  await app.press("id:nav-tasks");
  await app.waitFor("id:tasks >> text:#sales");
});

test("reads the archive again with the next list when that failed", async () => {
  const server = withTask();
  let down = true;
  const app = await start({ ...server.network, [`GET ${ORG}/jobs?archived=1`]: () => {
    server.reads.push("archived");
    return down ? { status: 503 } : { body: { mine: server.jobs.filter(({ archivedAt }) => archivedAt), team: [] } satisfies JobList };
  } } as Network, { ...COMPUTER, clock: { time: new Date("2026-12-21T09:00:00Z") } });
  await app.waitUntil(() => server.reads.includes("archived"));
  down = false;
  await app.clock!.runFor(20_000);
  await app.waitFor("id:archived");
});

test("offers for each conversation only what can be done with it", async () => {
  const server = keeper([talk("plan", "Weekly plan"), talk("asks", "Reorder", { state: "asks" }), silent("digest", "Mail digest"), talk("ads", "Ad spend", { from: BEN }), silent("shared", "Team numbers", { from: BEN })]);
  const app = await start(server.network);
  await app.waitFor("id:job-shared");
  const menu = async (id: string) => {
    await app.rightClick(`id:job-${id}`);
    await app.wait(200);
    const found = offers(app);
    if (found.length) { await app.keyboard.press("escape"); await app.waitFor("role:menuitem", { state: "gone" }); }
    return found;
  };
  expect(await menu("plan")).toEqual(["Rename", "Pin", "Archive", "Delete"]);
  expect(await menu("asks")).toEqual(["Rename", "Pin", "Delete"]);
  expect(await menu("digest")).toEqual(["Delete"]);
  expect(await menu("ads")).toEqual(["Rename", "Pin", "Archive", "Delete conversation"]);
  expect(await menu("shared")).toEqual([]);
  expect(app.count("role:button[More for “Team numbers”]")).toBe(0);
  // What the member said about a teammate's job goes alone.
  await pick(app, "Ad spend", "Delete conversation");
  await app.waitFor("role:alertdialog >> text:Only your conversation about it is deleted. The job itself stays. This can't be undone.");
  await app.press("role:alertdialog >> role:button[Delete conversation]");
  await app.waitFor("id:job-ads", { state: "gone" });
});

test("stays as it was with a server that cannot do any of this", async () => {
  const older = ({ conversation: _, pinnedAt: __, archivedAt: ___, ...job }: Job) => job as Job;
  const server = keeper([talk("plan", "Weekly plan"), talk("ads", "Ad spend", { from: BEN })].map(older));
  // It does not know the parameter, and answers with the list. It takes no POST there.
  const list = { body: { mine: server.jobs.slice(0, 1), team: server.jobs.slice(1) } };
  const app = await start({ ...server.network, [`POST ${ORG}/jobs/search`]: { status: 405 }, [`GET ${ORG}/jobs?archived=1`]: () => { server.reads.push("archived"); return list; } } as Network);
  await app.waitFor("id:job-plan");
  await app.rightClick("id:job-plan");
  await app.waitFor("role:menuitem[Delete]");
  expect(offers(app)).toEqual(["Delete"]);
  await app.keyboard.press("escape");
  await app.waitFor("role:menuitem", { state: "gone" });
  await app.keyboard.press("mod+k");
  await app.type("label:Search chats and pages", "week");
  await app.wait(700);
  expect([app.count("id:search >> text:Weekly plan"), app.count("id:search >> text:Ad spend"), app.count("text:Couldn't search your messages")]).toEqual([1, 0, 0]);
  expect([app.count("id:archived"), server.reads.includes("archived")]).toEqual([0, false]);

  const phone = await start(server.network, PHONE);
  await phone.waitFor("id:job-plan");
  expect(phone.count("id:job-search")).toBe(0);
});

const AT = "2026-12-20T08:00:00Z";
test("finds what was said, asks the server once the member stops typing, and drops an answer that comes too late", async () => {
  const late: (() => void)[] = [];
  let down = false;
  const server = keeper([talk("plan", "Weekly plan"), talk("old", "Old idea", { archivedAt: AT })], async (words) => {
    if (words === "pla") await new Promise<void>((resolve) => { late.push(resolve); });
    if (down) return null;
    if (words === "pla") return [{ id: "gone", title: "Too late", excerpt: "pla", at: AT }];
    if (words === "zebra") return [];
    if (words === "week") return [{ id: "plan", title: "Weekly plan", excerpt: "A quiet week for the shop", at: AT }];
    return [{ id: "chat", title: "Setall", excerpt: "Order plants for the office", at: AT }, { id: "old", title: "Old idea", excerpt: "We could plant herbs", at: AT }];
  });
  const app = await start(server.network);
  await app.waitFor("id:archived");
  const type = (words: string) => app.type("label:Search chats and pages", words);
  await app.keyboard.press("mod+k");
  await type("p"); await type("l"); await type("a");
  // The names that fit are there before the server has said anything.
  await app.waitFor("id:search >> text:Weekly plan");
  await app.waitUntil(() => server.searches.length === 1);
  await type("nt");
  await app.waitFor("id:search >> text:Old idea");
  late.forEach((answer) => answer());
  await app.wait(300);
  expect([server.searches, app.count("text:Too late"), app.count("id:search >> text:Weekly plan")]).toEqual([["pla", "plant"], 0, 0]);
  expect(app.texts().some((text) => text.includes("Order plants for the office"))).toBe(true);
  // One that is archived says so, and opens all the same.
  await app.waitFor("id:search >> text:Archived");
  await app.press("id:search >> text:Old idea");
  await app.waitFor("text:This is old.");

  // The main chat is a match like any other.
  await app.keyboard.press("mod+k");
  await type("plant");
  await app.waitFor("id:search >> text:Old idea");
  await app.keyboard.press("enter");
  await app.waitFor("text:This is chat.");

  // What was said comes to a row that already stands there for its name.
  await app.keyboard.press("mod+k");
  await type("week");
  await app.waitFor("id:search >> text:Weekly plan");
  await app.waitUntil(() => app.texts().some((text) => text.includes("A quiet week for the shop")));
  await app.clear("label:Search chats and pages");
  await type("zebra");
  await app.waitFor("text:Nothing found");
  await app.clear("label:Search chats and pages");
  down = true;
  await type("plan");
  await app.waitFor("text:Couldn't search your messages");
  // What fits by its name is still there.
  expect(app.count("id:search >> text:Weekly plan")).toBe(1);
  down = false;
  await app.press("role:button[Try again]");
  await app.waitFor("text:Couldn't search your messages", { state: "gone" });
  await app.waitFor("id:search >> text:Old idea");
});

test("does the same on a phone: under a held finger, in the conversation's options and with a field over the list", async () => {
  const server = keeper([talk("plan", "Weekly plan"), talk("stock", "Stock check"), talk("ads", "Ad spend", { from: BEN })], (words) => words === "herbs" ? [{ id: "plan", title: "Weekly plan", excerpt: "Buy herbs on Monday", at: AT }] : []);
  const app = await start(server.network, PHONE);
  await app.waitFor("id:job-plan");
  // A held finger gets the same sheet as the conversation's own options, under its name.
  await app.longPress("id:job-stock");
  await app.waitFor("role:button[Pin]");
  expect([app.count("text:Stock check"), app.count("text:Only you"), app.count("role:menuitem"), app.count("id:job")]).toEqual([2, 1, 0, 0]);
  expect(["Rename", "Archive", "Delete"].map((name) => app.count(`role:button[${name}]`))).toEqual([1, 1, 1]);
  await app.press("role:button[Close]");
  await app.waitFor("role:button[Pin]", { state: "gone" });
  await app.longPress("id:job-ads");
  await app.waitFor("text:Everyone in Green Foods");
  await app.press("role:button[Close]");
  await app.waitFor("text:Everyone in Green Foods", { state: "gone" });
  await app.longPress("id:job-stock");
  await app.press("role:button[Pin]");
  await app.waitFor("text:Pinned");
  expect(order(app, "plan", "stock")).toEqual(["stock", "plan"]);

  const options = async (title: string, item: string) => {
    await app.press(`role:button[${title}, Only you, Options]`);
    await app.waitFor(`text:${item}`);
    await app.press(`text:${item}`);
    await app.waitFor("text:Delete", { state: "gone" });
  };
  await app.press("id:job-plan");
  await app.waitFor("text:This is plan.");
  await options("Weekly plan", "Rename");
  await app.waitFor("id:job-name");
  await app.clear("id:job-name");
  await app.type("id:job-name", "Plan B");
  await app.press("role:button[Save]");
  await app.waitFor("id:job-name", { state: "gone" });
  await app.waitFor("id:job >> text:Plan B");
  await options("Plan B", "Archive");
  // The way back leads to the list, which no longer has it.
  await app.waitFor("id:job", { state: "gone" });
  await app.waitFor("id:job-plan", { state: "gone" });
  await app.press("id:archived");
  await app.press("id:job-plan");
  await app.waitFor("id:job >> text:Plan B");
  await options("Plan B", "Unarchive");
  await app.waitUntil(() => server.jobs.find(({ id }) => id === "plan")?.archivedAt === null);
  await app.press("role:button[Back]");
  await app.waitFor("id:job", { state: "gone" });
  await app.waitFor("id:archived", { state: "gone" });

  await app.type("id:job-search", "herbs");
  await app.waitFor("id:found-plan");
  expect(app.count("id:job-stock")).toBe(0);
  await app.press("id:found-plan");
  await app.waitFor("text:This is plan.");
  await app.press("role:button[Back]");
  await app.clear("id:job-search");
  await app.type("id:job-search", "zebra");
  await app.waitFor("text:Nothing found");
  await app.press("role:button[Clear]");
  await app.waitFor("id:job-stock");
  expect([app.value("id:job-search"), app.count("role:button[Clear]")]).toEqual(["", 0]);
});
