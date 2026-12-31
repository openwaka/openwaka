import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Job, JobList, MemberContext, SetupState } from "../../packages/protocol/src/api";

// Headless only: the platforms' test hosts have no size of their own to change.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;
type Network = Exclude<NonNullable<NonNullable<Parameters<typeof open>[1]>["network"]>, string>;
type Routes = { [route: string]: Network[keyof Network] };

const job = (id: string, title: string, changes: Partial<Job> = {}): Job =>
  ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null, ...changes });
const context = (changes: object = {}, role: "admin" | "member" = "admin") =>
  ({ body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role }], user: { name: "Ann Lee", image: null }, ...changes } satisfies MemberContext });
const BEN = { from: { name: "Ben Ode", image: null } };

/** A wide window of a member who has jobs. A route of `network` answers before the usual one. */
async function start(network: Routes = {}, options: { platform?: "macos" | "ios"; width?: number; height?: number } = COMPUTER) {
  const app = await open("./App.tsx", {
    ...options, storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" }, localeSettings: { languages: ["en"] },
    network: {
      ...network,
      [`GET ${SERVER}/api/me/context*`]: network[`GET ${SERVER}/api/me/context*`] ?? context(),
      [`GET ${ORG}/jobs`]: network[`GET ${ORG}/jobs`] ?? { body: { mine: [job("plan", "Weekly plan"), job("stock", "Stock check", { state: "asks" })], team: [job("ads", "Ad spend", BEN)] } satisfies JobList },
      [`GET ${SERVER}/eve/v1/web*`]: network[`GET ${SERVER}/eve/v1/web*`] ?? (({ url }: { url: string }) => {
        const id = new URL(url).searchParams.get("conversation") ?? "chat";
        return { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: `This is ${id}.` }] }], pending: [], handled: ["hello"] } satisfies ChatHistory };
      }),
    },
  });
  await app.waitFor("id:ask");
  return app;
}
const top = (app: App, selector: string) => app.layout(selector)!.y;
const selected = (app: App, selector: string) => app.accessibility(selector)?.selected === true;

test("shows the pages that the team has beside every page of a wide window, and how much waits on them", async () => {
  const app = await start({
    [`GET ${SERVER}/api/me/context*`]: context({ goals: true, activity: true }),
    [`GET ${ORG}/activity`]: { body: { waiting: [{ unread: true }, { unread: false }], openRequests: 2 } },
    [`GET ${ORG}/goals`]: { body: { goals: [{ mine: true, state: "waiting" }, { mine: false, state: "waiting" }, { mine: true, state: "active" }] } },
  });
  await app.waitUntil(() => app.accessibility("id:nav-activity")?.name === "Activity, 3 waiting, opens in your browser");
  expect(app.accessibility("id:nav-goals")?.name).toBe("Goals, 1 waiting, opens in your browser");
  const order = ["ask", "nav-activity", "nav-goals", "nav-apps", "nav-tasks", "nav-tools", "nav-docs", "nav-skills"].map((id) => top(app, `id:${id}`));
  expect(order).toEqual([...order].sort((one, other) => one - other));
  expect(selected(app, "id:ask")).toBe(true);
  for (const place of ["apps", "tools", "docs"]) {
    await app.press(`id:nav-${place}`);
    await app.waitUntil(() => selected(app, `id:nav-${place}`) && !selected(app, "id:ask"));
  }
  await app.press("id:ask");
  await app.waitFor("text:This is chat.");
});

test("opens the pages that only the web console has in the browser, from the sidebar and from the search, and stays where it was", async () => {
  const app = await start({
    [`GET ${SERVER}/api/me/context*`]: context({ goals: true, activity: true }),
    [`GET ${ORG}/activity`]: { body: { waiting: [], openRequests: 0 } }, [`GET ${ORG}/goals`]: { body: { goals: [] } },
  });
  await app.waitFor("id:nav-goals");
  const pages = [["activity", "Activity", "/activity"], ["goals", "Goals", "/goals"], ["tasks", "Scheduled tasks", "/reminders"], ["skills", "Skills", "/skills"]] as const;
  for (const [place, name, path] of pages) {
    const before = app.openedUrls().length;
    await app.press(`id:nav-${place}`);
    await app.waitUntil(() => app.openedUrls().length === before + 1);
    await app.keyboard.press("mod+k");
    await app.type("label:Search chats and pages", name);
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.openedUrls().length === before + 2);
    await app.waitFor("id:search", { state: "gone" });
    expect(app.openedUrls().slice(before)).toEqual([`${SERVER}${path}?org=org`, `${SERVER}${path}?org=org`]);
    expect([selected(app, `id:nav-${place}`), selected(app, "id:ask"), app.count("text:This is chat.")]).toEqual([false, true, 1]);
  }
});

test("asks how much waits only while a sidebar shows it, and at once when the window becomes wide", async () => {
  const asked: string[] = [];
  const answer = (body: object) => ({ url }: { url: string }) => { asked.push(new URL(url).pathname.split("/").at(-1)!); return { body }; };
  const app = await start({
    [`GET ${SERVER}/api/me/context*`]: context({ goals: true, activity: true }),
    [`GET ${ORG}/activity`]: answer({ waiting: [{ unread: true }], openRequests: 0 }), [`GET ${ORG}/goals`]: answer({ goals: [] }),
  }, { platform: "ios", width: 390, height: 844 });
  await app.press("id:job-plan");
  await app.waitFor("text:This is plan.");
  await app.wake();
  await app.wait(300);
  expect(asked).toEqual([]);
  await app.setViewport(1180, 820);
  await app.waitUntil(() => app.accessibility("id:nav-activity")?.name === "Activity, 1 waiting, opens in your browser");
  expect(asked.toSorted()).toEqual(["activity", "goals"]);
});

test("gives a conversation beside the sidebar one column of 680 points, in the middle of what the sidebar leaves", async () => {
  const words = "Words that need more than one line. ".repeat(12).trim();
  const app = await start({ [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: words }] }], pending: [], handled: ["hello"] } satisfies ChatHistory } });
  await app.waitFor(`text:${words}`);
  const { x, width } = app.layout(`text:${words}`)!;
  // The sidebar takes 248 of the 1280, and the same room is left on both sides.
  expect([x, width]).toEqual([248 + (1280 - 248 - 680) / 2, 680]);
});

test("leaves out the pages that the team does not have, and asks the server nothing about them", async () => {
  const asked: string[] = [];
  const app = await start({ [`GET ${ORG}/activity`]: ({ url }) => { asked.push(url); return { status: 404 }; }, [`GET ${ORG}/goals`]: ({ url }) => { asked.push(url); return { status: 404 }; } });
  await app.waitFor("id:nav-apps");
  await app.wait(300);
  expect([app.count("id:nav-activity"), app.count("id:nav-goals"), asked]).toEqual([0, 0, []]);
});

test("lists the member's conversations in the server's order, and what teammates share under them", async () => {
  const app = await start();
  await app.waitFor("id:job-ads");
  expect(top(app, "id:job-plan")).toBeLessThan(top(app, "id:job-stock"));
  expect(top(app, "id:job-stock")).toBeLessThan(top(app, "id:job-ads"));
  expect(["plan", "stock", "ads"].map((id) => app.accessibility(`id:job-${id}`)?.name)).toEqual(["Weekly plan, Done", "Stock check, Needs your answer", "Ad spend, Ben, Done"]);
  await app.press("id:job-stock");
  await app.waitFor("text:This is stock.");
  expect([selected(app, "id:job-stock"), selected(app, "id:job-plan"), selected(app, "id:ask")]).toEqual([true, false, false]);
  // The second one of the list has the third shortcut, after the main chat.
  await app.keyboard.press("mod+2");
  await app.waitFor("text:This is plan.");
});

test("says that the conversations could not be read, and reads them again", async () => {
  let down = true;
  const app = await start({ [`GET ${ORG}/jobs`]: () => down ? { status: 503 } : { body: { mine: [], team: [] } satisfies JobList } });
  await app.waitFor("id:sidebar >> text:Couldn't load this");
  down = false;
  await app.press("id:sidebar >> role:button[Try again]");
  await app.waitFor("text:Your chats will be here.");
});

test("deletes a conversation from its row's menu once the member has said yes, and keeps it when the server refuses", async () => {
  let mine = [job("plan", "Weekly plan"), job("stock", "Stock check")];
  let refuse = true;
  const app = await start({
    [`GET ${ORG}/jobs`]: () => ({ body: { mine, team: [job("ads", "Ad spend", BEN)] } satisfies JobList }),
    [`DELETE ${ORG}/jobs/stock`]: () => {
      if (refuse) return { status: 503 };
      mine = mine.filter(({ id }) => id !== "stock");
      return { body: {} };
    },
  });
  await app.press("id:job-stock");
  await app.waitFor("text:This is stock.");
  await app.rightClick("id:job-stock");
  await app.press("role:menuitem[Delete job]");
  await app.press("role:alertdialog >> role:button[Cancel]");
  await app.waitFor("role:alertdialog", { state: "gone" });
  // The same menu stands behind a button, for whoever has no right button or only the keyboard.
  await app.press("role:button[More for “Stock check”]");
  await app.press("role:menuitem[Delete job]");
  await app.press("role:alertdialog >> role:button[Delete job]");
  await app.waitFor("role:alert");
  expect(app.count("id:job-stock")).toBe(1);
  refuse = false;
  await app.rightClick("id:job-stock");
  await app.press("role:menuitem[Delete job]");
  await app.press("role:alertdialog >> role:button[Delete job]");
  await app.waitFor("id:job-stock", { state: "gone" });
  // Its page goes with it.
  await app.waitFor("text:This is chat.");
  // A teammate's is not the member's to delete here.
  await app.rightClick("id:job-ads");
  await app.wait(300);
  expect([app.count("role:menuitem[Delete job]"), app.count("role:button[More for “Ad spend”]")]).toEqual([0, 0]);
});

test("keeps the menu of a conversation open while the list is read again", async () => {
  let state: Job["state"] = "working";
  const app = await start({ [`GET ${ORG}/jobs`]: () => ({ body: { mine: [job("plan", "Weekly plan"), job("stock", "Stock check", { state }), ...(state === "ready" ? [job("new", "Another")] : [])], team: [] } satisfies JobList }) });
  await app.press("role:button[More for “Stock check”]");
  await app.waitFor("role:menuitem[Delete job]");
  state = "ready";
  await app.wake();
  await app.waitFor("id:job-new");
  expect(app.accessibility("id:job-stock")?.name).toBe("Stock check, Ready for you to check");
  expect(app.count("role:menuitem[Delete job]")).toBe(1);
});

test("finds a conversation, a page and the settings with the keyboard alone", async () => {
  const app = await start();
  const search = async (words: string) => {
    await app.keyboard.press("mod+k");
    await app.waitFor("id:search");
    await app.type("label:Search chats and pages", words);
    await app.keyboard.press("enter");
    await app.waitFor("id:search", { state: "gone" });
  };
  await search("stock");
  await app.waitFor("text:This is stock.");
  await search("chat apps");
  await app.waitUntil(() => selected(app, "id:nav-apps"));
  await search("settings");
  await app.waitFor("id:computer");
  // A list without what the member looks for says so.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:search");
  await app.type("label:Search chats and pages", "zebra");
  await app.waitFor("text:Nothing found");
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
  await app.waitFor("id:search", { state: "gone" });
  await app.keyboard.press("mod+n");
  await app.waitFor("id:job");
});

test("has the settings in place of the pages until the member goes back", async () => {
  const app = await start();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:computer");
  expect([app.count("id:nav-apps"), app.count("id:job-plan"), selected(app, "id:settings-computer")]).toEqual([0, 0, true]);
  await app.press("id:settings-account");
  await app.waitFor("id:account");
  await app.press("id:settings-billing");
  await app.waitUntil(() => app.openedUrls().at(-1) === `${SERVER}/billing?org=org`);
  await app.press("role:button[Back to Waka]");
  await app.waitFor("id:nav-apps");
  await app.press("role:button[Your account]");
  await app.press("role:menuitem >> text:Settings");
  await app.waitFor("id:computer");
});

test("shows an admin how far the team has come, with the credits that the server names, until they close it", async () => {
  const setup = { tools: true, teammates: false, apps: ["slack"], linked: [], rewards: [{ stage: "signup", credits: 1000, unlockedAt: "2026-12-20T08:00:00Z" }, { stage: "team", credits: 2500, unlockedAt: null }] } satisfies SetupState;
  const app = await start({ [`GET ${ORG}/setup`]: { body: setup } });
  await app.waitFor("id:setup-meter >> text:1/3");
  await app.waitFor("id:setup-meter >> text:2,500 credits to unlock");
  await app.press("id:setup-meter >> text:Set up Waka");
  await app.waitFor("id:setup-page >> text:1,000 of 3,500 free credits unlocked");
  await app.press("role:button[Hide setup guide]");
  await app.waitFor("id:setup-meter", { state: "gone" });
  expect(app.storage()["setup-meter:org"]).toBe("closed");
});

test("keeps the sidebar's setup away from members, who can do none of its steps", async () => {
  const app = await start({ [`GET ${SERVER}/api/me/context*`]: context({}, "member"), [`GET ${ORG}/setup`]: { body: { tools: true, teammates: false, apps: ["slack"], linked: [], rewards: [] } satisfies SetupState } });
  await app.waitFor("id:job-plan");
  await app.wait(300);
  expect(app.count("id:setup-meter")).toBe(0);
});

test("has one page over the other on a phone, whose home page takes a new job only in the panel for it", async () => {
  const app = await start({}, { platform: "ios", width: 390, height: 844 });
  await app.waitFor("id:job-stock >> text:Needs your answer");
  expect([app.count("id:sidebar"), app.count("role:textbox"), app.count("role:button[New job]")]).toEqual([0, 0, 1]);
  expect(app.layout("id:job-stock")!.height).toBeGreaterThanOrEqual(44);
  await app.longPress("id:job-stock");
  await app.waitFor("role:menuitem[Delete job]");
});
