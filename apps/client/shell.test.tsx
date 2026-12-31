import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, DocList, DocRequests, Goal, GoalList, Job, JobList, JobSearch, MemberContext, SetupState, Waiting } from "../../packages/protocol/src/api";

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
const goal = (id: string, mine: boolean, state: Goal["state"]): Goal => ({ id, title: id, state, mine, owner: { name: "Ann Lee" }, steps: { done: 0, total: 0 }, nextCheckAt: null, endedAt: null });
const BEN = { from: { name: "Ben Ode", image: null } };

/** A wide window of a member who has jobs. A route of `network` answers before the usual one. */
async function start(network: Routes = {}, options: { platform?: "macos" | "ios"; width?: number; height?: number } = COMPUTER, storage: Record<string, string> = { "welcomed:org": "1" }) {
  const app = await open("./App.tsx", {
    ...options, storage: { server: SERVER, token: "session.signature", ...storage }, localeSettings: { languages: ["en"] },
    network: {
      ...network,
      [`GET ${SERVER}/api/me/context*`]: network[`GET ${SERVER}/api/me/context*`] ?? context(),
      [`GET ${ORG}/jobs`]: network[`GET ${ORG}/jobs`] ?? { body: { mine: [job("plan", "Weekly plan"), job("stock", "Stock check", { state: "asks" })], team: [job("ads", "Ad spend", BEN)] } satisfies JobList },
      [`GET ${SERVER}/eve/v1/web*`]: network[`GET ${SERVER}/eve/v1/web*`] ?? (({ url }) => {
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
    [`GET ${ORG}/activity`]: { body: { waiting: [{ id: "a", kind: "approval", source: "web", title: "Reorder it?", at: "2026-12-20T08:00:00Z", url: null, href: null, room: null, question: null, run: null }], openRequests: 2 } satisfies Waiting },
    [`GET ${ORG}/activity/requests`]: { body: { received: ["plan", "sales"].map((docId) => ({ docId, memberId: "ben", title: docId, name: "Ben", state: "open", at: "2026-12-20T08:00:00Z" })) } satisfies DocRequests },
    [`GET ${ORG}/goals`]: { body: { goals: [goal("a", true, "waiting"), goal("b", false, "waiting"), goal("c", true, "active")] } satisfies GoalList },
  });
  await app.waitUntil(() => app.accessibility("id:nav-activity")?.name === "Activity, 3 waiting");
  expect(app.accessibility("id:nav-goals")?.name).toBe("Goals, 1 waiting");
  const order = ["ask", "nav-activity", "nav-goals", "nav-apps", "nav-tasks", "nav-tools", "nav-docs", "nav-files", "nav-skills"].map((id) => top(app, `id:${id}`));
  expect(order).toEqual([...order].sort((one, other) => one - other));
  expect(selected(app, "id:ask")).toBe(true);
  for (const place of ["activity", "goals", "apps", "tasks", "tools", "docs", "files", "skills"]) {
    await app.press(`id:nav-${place}`);
    await app.waitUntil(() => selected(app, `id:nav-${place}`) && !selected(app, "id:ask"));
  }
  await app.press("id:ask");
  await app.waitFor("text:This is chat.");
});

/** The pages by their names in the sidebar. */
const PAGES = [["Activity", "activity"], ["Goals", "goals"], ["Chat apps", "chat-apps"], ["Automations", "tasks"], ["Integrations", "tools"], ["Docs", "docs"], ["Files", "files"], ["Skills", "skills"]] as const;
const EVERYTHING: Routes = {
  [`GET ${SERVER}/api/me/context*`]: context({ goals: true, activity: true }), [`GET ${ORG}/activity`]: { body: { waiting: [] } }, [`GET ${ORG}/goals`]: { body: { goals: [] } },
};

test("opens every page of the sidebar by its name", async () => {
  const app = await start(EVERYTHING);
  for (const [name, page] of PAGES) {
    await app.press(`id:sidebar >> role:button[${name}]`);
    await app.waitFor(`id:${page} >> role:header[${name}]`);
  }
});

test("opens every page on a phone from the member's picture, and goes back home", async () => {
  const app = await start(EVERYTHING, { platform: "ios" });
  for (const [name, page] of PAGES) {
    await app.press("role:button[Your account]");
    await app.press(`text:${page === "tools" ? "Tools" : name}`);
    await app.waitFor("text:Sign out", { state: "gone" });
    await app.waitFor(`id:${page}`);
    await app.press(`role:button[${page === "tools" ? "Back" : "Home"}]`);
    await app.waitFor(`id:${page}`, { state: "gone" });
  }
});

test("leads a new member who looks at the tools first back to the choice of their first update", async () => {
  const none = { active: 0, reconnecting: 0, expired: 0 }, one = { ...none, active: 1 };
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
    [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [], pending: [], handled: [] } satisfies ChatHistory },
    [`GET ${ORG}/connectors`]: { body: { runtime: "ready", canManage: true, categories: [], services: [{ service: "gmail", displayName: "Gmail", iconUrl: null, description: "Mail", searchAliases: [], categoryIds: [], accounts: { ...one, personal: one, department: none, shared: none, team: none } }] } },
  }, COMPUTER, {});
  await app.waitFor("id:updates");
  await app.press("role:button[Integrations]");
  await app.waitFor("id:first-update-row >> text:1 tool connected so far");
  await app.press("role:button[Show my first update]");
  await app.press("role:button[Skip for now]");
  await app.waitFor("id:updates", { state: "gone" });
  await app.press("role:button[Integrations]");
  await app.waitFor("id:tools");
  expect(app.count("id:first-update-row")).toBe(0);
});

test("says under a report when the next one comes, and changes that from there", async () => {
  const sales = job("sales", "Store sales", { task: { id: "t", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5, 6, 7] }, channel: "slack", room: null } });
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [sales], team: [] } satisfies JobList },
    [`GET ${ORG}/jobs/sales`]: { body: { ...sales, results: [] } },
    [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: "Yesterday\n\n# $4,120\n\nUp 6% on last week\n\n- **Orders** 31\n- **Returns** 2" }] }], pending: [], handled: ["hello"] } satisfies ChatHistory },
  });
  await app.press("id:job-sales");
  await app.waitFor("text:$4,120");
  // The card of the report says it, so nothing under the conversation does.
  expect(app.count("id:schedule")).toBe(0);
  await app.press("role:button[Change When it runs]");
  await app.waitFor("role:dialog >> text:Every day at 8:30 AM");
});

test("turns a paused job on again with a new time, as its button says", async () => {
  const asked: unknown[] = [];
  const stock = job("stock", "Stock check", { state: "paused", task: { id: "t", status: "paused", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5] }, channel: "slack", room: null } });
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [stock], team: [] } satisfies JobList },
    [`GET ${ORG}/jobs/stock`]: { body: { ...stock, results: [] } },
    [`PATCH ${ORG}/reminders/t`]: ({ body }) => { asked.push(JSON.parse(body!)); return { body: {} }; },
  });
  await app.press("id:job-stock");
  await app.press("id:schedule >> role:button[Change When it runs]");
  await app.press("role:dialog >> role:button[Friday]");
  await app.press("role:dialog >> role:button[Save and resume]");
  await app.waitFor("role:dialog", { state: "gone" });
  expect(asked).toEqual([{ schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4] }, status: "active" }]);
});

test("asks for another time right where Change stands, and says there when the server refuses it", async () => {
  let taken = false;
  const asked: unknown[] = [];
  const stock = job("stock", "Stock check", { task: { id: "t", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5] }, channel: "slack", room: null } });
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [stock], team: [] } satisfies JobList },
    [`GET ${ORG}/jobs/stock`]: { body: { ...stock, results: [] } },
    [`GET ${ORG}/channels/slack`]: { body: { configured: true, connected: true, workspaceName: "Green Foods", canManage: true, installUrl: "/x", openUrl: null } },
    [`GET ${ORG}/channels/slack/join`]: { body: { channels: [{ id: "C1", name: "stores", isMember: true, isExternal: false, people: 9 }], missingScope: false } },
    [`PATCH ${ORG}/reminders/t`]: ({ body }) => { asked.push(JSON.parse(body!)); return taken ? { body: {} } : { status: 503 }; },
  });
  const refused = "role:dialog >> text:Couldn't save the change";
  await app.press("id:job-stock");
  await app.press("id:schedule >> role:button[Change When it runs]");
  await app.press("role:dialog >> role:button[Friday]");
  await app.press("role:button[Save]");
  // The days stay as the member chose them.
  await app.waitFor(refused);
  await app.waitFor("role:dialog >> text:Every Mon, Tue, Wed, Thu at 6:00 PM");
  taken = true;
  await app.press("role:button[Save]");
  await app.waitFor("role:dialog", { state: "gone" });
  const four = { schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4] } };
  expect(asked).toEqual([four, four]);

  taken = false;
  await app.press("id:bar");
  await app.press("role:menuitem[Where the result goes]");
  // What went wrong with the time is no news here.
  await app.waitFor("text:#stores");
  expect(app.count(refused)).toBe(0);
  await app.press("text:#stores");
  await app.waitFor(refused);
  expect([app.count("text:#stores"), app.count("role:dialog >> text:Delete")]).toEqual([1, 0]);
});

test("marks in the search what the sidebar marks, in the same way", async () => {
  const states = ["asks", "ready", "failed", "working", "paused", "idle"] as const;
  const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: states.map((state) => job(state, `Is ${state}`, { state })), team: [] } satisfies JobList } });
  await app.waitFor("id:job-idle");
  const marks = (place: string) => ({
    all: app.count(`${place} >> id:news`),
    dots: [0, 1, 2].map((at) => { const { backgroundColor, cornerRadii } = app.viewStyle(`${place} >> id:dot >> nth=${at}`)!; return { backgroundColor, cornerRadii }; }),
    sizes: [0, 1, 2, 3, 4].map((at) => { const { width, height } = app.layout(`${place} >> id:news >> nth=${at}`)!; return [width, height]; }),
  });
  const beside = marks("id:sidebar");
  expect([beside.all, beside.dots.map(({ backgroundColor }) => backgroundColor)]).toEqual([5, ["#e8a317ff", "#1029d6ff", "#b42318ff"]]);
  await app.keyboard.press("mod+k");
  await app.waitFor("id:search >> id:dot");
  expect(marks("id:search")).toEqual(beside);
});

test("leads from the ideas for a new chat to all skills", async () => {
  const app = await start();
  await app.keyboard.press("mod+n");
  await app.press("role:button[Browse all skills]");
  await app.waitFor("id:skills");
  expect(selected(app, "id:nav-skills")).toBe(true);
});

test("cuts names that have no room, and keeps them within the buttons that open their menus", async () => {
  const LONG = "Compare our blanket prices with Fernhill and Loomworks before the spring sale";
  const TEAM = "Green Foods and Household Goods International Holdings", ANN = "Ann-Katharina Wilhelmina Leeuwenhoek-Schmidt";
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [job("plan", LONG)], team: [] } satisfies JobList },
    [`GET ${SERVER}/api/me/context*`]: context({ organizations: [{ id: "org", name: TEAM, role: "admin" }], user: { name: ANN, image: null } }),
  }, { ...COMPUTER, width: 680 });
  await app.press("id:job-plan");
  await app.waitFor("text:This is plan.");
  for (const [button, name] of [["id:bar", LONG], ["id:team-pill", TEAM], ["role:button[Your account]", ANN]] as const) {
    const [box, words] = [app.layout(button)!, app.layout(`${button} >> text:${name}`)!];
    expect([name, words.x >= box.x, words.x + words.width <= box.x + box.width]).toEqual([name, true, true]);
  }
  const [bar, begin] = [app.layout("id:bar")!, app.layout("id:bar-new")!];
  expect(bar.x + bar.width).toBeLessThanOrEqual(begin.x);
});

test("gives a conversation beside the sidebar one column of 720 points, in the middle of what the sidebar leaves", async () => {
  const words = "Words that need more than one line. ".repeat(12).trim();
  const app = await start({ [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: words }] }], pending: [], handled: ["hello"] } satisfies ChatHistory } });
  await app.waitFor(`text:${words}`);
  const { x, width } = app.layout(`text:${words}`)!;
  // The sidebar takes 248 of the 1280, and the same room is left on both sides. Setall's mark takes 42 of the column.
  const left = 248 + (1280 - 248 - 720) / 2;
  expect([x, x + width]).toEqual([left + 42, left + 720]);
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
  await app.press("role:menuitem[Delete]");
  await app.press("role:alertdialog >> role:button[Cancel]");
  await app.waitFor("role:alertdialog", { state: "gone" });
  // The same menu stands behind a button, for whoever has no right button or only the keyboard.
  await app.press("role:button[More for “Stock check”]");
  await app.press("role:menuitem[Delete]");
  await app.press("role:alertdialog >> role:button[Delete]");
  await app.waitFor("role:alert");
  expect(app.count("id:job-stock")).toBe(1);
  refuse = false;
  await app.rightClick("id:job-stock");
  await app.press("role:menuitem[Delete]");
  await app.press("role:alertdialog >> role:button[Delete]");
  await app.waitFor("id:job-stock", { state: "gone" });
  // Its page goes with it.
  await app.waitFor("text:This is chat.");
  // A teammate's is not the member's to delete here.
  await app.rightClick("id:job-ads");
  await app.wait(300);
  expect([app.count("role:menuitem[Delete]"), app.count("role:button[More for “Ad spend”]")]).toEqual([0, 0]);
});

test("keeps the menu of a conversation open while the list is read again", async () => {
  let state: Job["state"] = "working";
  const app = await start({ [`GET ${ORG}/jobs`]: () => ({ body: { mine: [job("plan", "Weekly plan"), job("stock", "Stock check", { state }), ...(state === "ready" ? [job("new", "Another")] : [])], team: [] } satisfies JobList }) });
  await app.press("role:button[More for “Stock check”]");
  await app.waitFor("role:menuitem[Delete]");
  state = "ready";
  await app.wake();
  await app.waitFor("id:job-new");
  expect(app.accessibility("id:job-stock")?.name).toBe("Stock check, Ready for you to check");
  expect(app.count("role:menuitem[Delete]")).toBe(1);
});

test("keeps the menus of the team, the member and the open conversation open while the list is read again", async () => {
  let more = false;
  const app = await start({ [`GET ${ORG}/jobs`]: () => ({ body: { mine: [job("plan", "Weekly plan", { conversation: true }), ...(more ? [job("new", "Another")] : [])], team: [] } satisfies JobList }) });
  await app.press("id:job-plan");
  await app.waitFor("text:This is plan.");
  for (const [trigger, item] of [["id:team-pill", "role:menuitem[Members and invitations]"], ["role:button[Your account]", "role:menuitem[Sign out]"], ["id:bar", "role:menuitem[Delete]"]]) {
    more = false;
    await app.wake();
    await app.waitFor("id:job-new", { state: "gone" });
    await app.press(trigger!);
    await app.waitFor(item!);
    more = true;
    await app.wake();
    await app.waitFor("id:job-new");
    expect([trigger, app.count(item!)]).toEqual([trigger, 1]);
    await app.keyboard.press("escape");
    await app.waitFor(item!, { state: "gone" });
  }
});

for (const [window, height] of [["a window", 800], ["a low window", 520]] as const) test(`keeps the search in its place however far the conversations are scrolled in ${window}`, async () => {
  const many = Array.from({ length: 40 }, (_, index) => job(`j${index}`, `Conversation ${index}`));
  const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: many, team: [] } satisfies JobList } }, { ...COMPUTER, height });
  await app.waitFor("id:job-j0");
  await app.scroll("id:recent", 5000);
  await app.waitUntil(() => top(app, "id:job-j39") < height);
  expect(top(app, "id:job-j0")).toBeLessThan(0);
  await app.press("id:find");
  await app.waitFor("id:search");
});

test("marks where the member is in a new chat, which no list has yet", async () => {
  const app = await start();
  await app.press("id:job-plan");
  await app.waitUntil(() => selected(app, "id:job-plan") && !selected(app, "id:ask"));
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => selected(app, "id:ask") && !selected(app, "id:job-plan"));
});

test("says beside the pointer what the mark of a conversation means", async () => {
  const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: [job("calm", "Calm"), job("failed", "Prices", { state: "failed" }), job("paused", "Watch", { state: "paused" })], team: [] } satisfies JobList } });
  for (const [id, says] of [["failed", "Didn't work"], ["paused", "Paused"]]) {
    await app.hover(`id:job-${id}`);
    await app.waitFor(`text:${says}`);
  }
  await app.hover("id:job-calm");
  await app.waitFor("text:Paused", { state: "gone" });
});

test("lists the first conversations in the Window menu, with the digits that open them", async () => {
  const many = Array.from({ length: 12 }, (_, index) => job(`j${index}`, `Conversation ${index}`));
  const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: many, team: [] } satisfies JobList } });
  await app.waitFor("id:job-j7");
  // On a Mac the digits belong to the items of the menu alone, so each of these is there.
  for (const [digit, id] of [[9, "job-j7"], [2, "job-j0"], [1, "ask"]]) {
    await app.keyboard.press(`mod+${digit}`);
    await app.waitUntil(() => selected(app, `id:${id}`));
  }
});

test("says what it did in the sidebar, over neither the page nor the member's row", async () => {
  for (const [width, sidebar] of [[1280, 248], [960, 248], [680, 216]]) {
    const stock = job("stock", "Stock check", { conversation: true });
    const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: [stock], team: [] } satisfies JobList }, [`PATCH ${ORG}/jobs/stock`]: { body: { ...stock, archivedAt: "2026-12-21T08:00:00Z" } } }, { ...COMPUTER, width });
    await app.rightClick("id:job-stock");
    await app.press("role:menuitem[Archive]");
    await app.waitFor("role:alert >> text:Archived “Stock check”");
    await app.wait(500);
    const note = app.layout("role:alert")!;
    expect(app.layout("id:sidebar")!.width).toBe(sidebar! - 1);
    expect([note.x >= 0, note.x + note.width < sidebar!, note.y + note.height <= top(app, "role:button[Your account]")]).toEqual([true, true, true]);
  }
});

test("keeps the sidebar in the narrowest window of a computer", async () => {
  const app = await start({ [`GET ${ORG}/automation-templates`]: { body: { items: [] } } }, { platform: "macos", width: 680, height: 520 });
  await app.press("id:job-stock");
  await app.waitFor("text:This is stock.");
  await app.press("id:nav-docs");
  await app.waitUntil(() => selected(app, "id:nav-docs"));
  // The ideas of a new chat stand under each other, where two in a row would show the start of their names.
  await app.keyboard.press("mod+n");
  const [one, other] = ["What can you do?", "Compare 2 competitors"].map((name) => `id:ideas >> text:${name}`);
  await app.waitFor(other!);
  expect(app.layout(one!)!.x).toBe(app.layout(other!)!.x);
  // A system may still make the window narrower than the app allows.
  await app.setViewport(500, 520);
  await app.wait(200);
  expect(app.count("id:sidebar")).toBe(1);
});

test("finds a conversation, a page and the settings with the keyboard alone", async () => {
  const app = await start({ [`POST ${ORG}/jobs/search`]: { body: { items: [] } satisfies JobSearch } });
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
  await app.press("role:button[Back to Setall]");
  await app.waitFor("id:nav-apps");
  // It leads to where they were, whichever settings they have looked at.
  await app.press("id:nav-apps");
  await app.waitFor("id:chat-apps");
  await app.keyboard.press("mod+,");
  await app.press("id:settings-account");
  await app.waitFor("id:account");
  await app.press("role:button[Back to Setall]");
  await app.waitFor("id:chat-apps");
  expect(selected(app, "id:nav-apps")).toBe(true);
  await app.press("role:button[Your account]");
  await app.press("role:menuitem >> text:Settings");
  await app.waitFor("id:computer");
});

test("shows an admin how far the team has come, with the credits that the server names, until they close it", async () => {
  const setup = { tools: true, teammates: false, apps: ["slack"], linked: [], rewards: [{ stage: "signup", credits: 1000, unlockedAt: "2026-12-20T08:00:00Z" }, { stage: "team", credits: 2500, unlockedAt: null }] } satisfies SetupState;
  const app = await start({ [`GET ${ORG}/setup`]: { body: setup } });
  await app.waitFor("id:setup-meter >> text:1/3");
  await app.waitFor("id:setup-meter >> text:2,500 credits to unlock");
  await app.press("id:setup-meter >> text:Set up Setall");
  await app.waitFor("id:setup-page >> text:1,000 of 3,500 free credits unlocked");
  // Whoever leaves before the end keeps the way back.
  await app.press("id:setup-page >> role:button[Do this later]");
  await app.waitFor("id:setup-page", { state: "gone" });
  await app.waitFor("id:setup-meter >> text:1/3");
  await app.press("role:button[Hide setup guide]");
  await app.waitFor("id:setup-meter", { state: "gone" });
  expect(app.storage()["setup-meter:org"]).toBe("closed");
});

test("says beside each step which credits it brings, so that they make up those of the page", async () => {
  const rewards = [{ stage: "signup", credits: 1000, unlockedAt: "2026-12-20T08:00:00Z" }, { stage: "slack", credits: 4000, unlockedAt: null }, { stage: "chat_app", credits: 500, unlockedAt: null }, { stage: "team", credits: 2500, unlockedAt: null }] satisfies SetupState["rewards"];
  let setup: SetupState = { tools: true, teammates: false, apps: ["slack", "telegram"], linked: [], rewards };
  const app = await start({ [`GET ${ORG}/setup`]: () => ({ body: setup }) });
  await app.press("id:setup-meter >> text:Set up Setall");
  await app.waitFor("id:setup-page >> text:1,000 of 8,000 free credits unlocked");
  expect(app.texts().filter((text) => text.startsWith("+"))).toEqual(["+4,000 credits", "+2,500 credits", "+500 credits"]);

  // With every step done there is nothing to put off.
  setup = { ...setup, teammates: true, linked: ["slack", "telegram"], rewards: rewards.map((reward) => ({ ...reward, unlockedAt: "2026-12-20T08:00:00Z" })) };
  const done = await start({ [`GET ${ORG}/setup`]: () => ({ body: setup }) });
  await done.wait(300);
  expect(done.count("id:setup-meter")).toBe(0);
});

test("puts a note where the setup stands and nothing else moves, and cuts a long name so that all of it can be read", async () => {
  const LONG = "Compare our blanket prices with Fernhill and Loomworks";
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [job("plan", LONG, { conversation: true }), job("stock", "Stock check")], team: [] } satisfies JobList },
    [`GET ${ORG}/setup`]: { body: { tools: true, teammates: false, apps: ["slack"], linked: [], rewards: [] } satisfies SetupState },
    [`PATCH ${ORG}/jobs/*`]: ({ body, url }) => ({ body: { ...job(url.split("/").at(-1)!, LONG, { conversation: true }), archivedAt: (JSON.parse(body!) as { archived: boolean }).archived ? "2026-12-20T08:00:00Z" : null } }),
  });
  await app.waitFor("id:setup-meter");
  const stands = () => ({ setup: app.shows("id:setup-meter"), list: app.layout("id:recent")!.height });
  const before = stands();
  await app.hover("id:job-plan");
  await app.press(`role:button[More for “${LONG}”]`);
  await app.press("role:menuitem[Archive]");
  await app.waitFor("text:/^Archived “Compare our .+…”$/");
  expect([before.setup, stands()]).toEqual([true, { ...before, setup: false }]);
  await app.press("role:button[Undo]");
  await app.waitUntil(() => stands().setup);
  expect(stands()).toEqual(before);
});

test("keeps the sidebar's setup away from members, who can do none of its steps", async () => {
  const app = await start({ [`GET ${SERVER}/api/me/context*`]: context({}, "member"), [`GET ${ORG}/setup`]: { body: { tools: true, teammates: false, apps: ["slack"], linked: [], rewards: [] } satisfies SetupState } });
  await app.waitFor("id:job-plan");
  await app.wait(300);
  expect(app.count("id:setup-meter")).toBe(0);
});

test("draws a line at each end of the conversations behind which there are more", async () => {
  const many = Array.from({ length: 40 }, (_, index) => job(`j${index}`, `Conversation ${index}`));
  const app = await start({ [`GET ${ORG}/jobs`]: { body: { mine: many, team: [] } satisfies JobList } });
  await app.waitFor("id:job-j0");
  const lines = () => [app.count("id:recent-over"), app.count("id:recent-under")].join();
  await app.waitUntil(() => lines() === "0,1");
  await app.scroll("id:recent", 300);
  await app.waitUntil(() => lines() === "1,1");
  await app.scroll("id:recent", 5000);
  await app.waitUntil(() => lines() === "1,0");
  const few = await start({});
  await few.waitFor("id:job-stock");
  await few.wait(300);
  expect([few.count("id:recent-over"), few.count("id:recent-under")]).toEqual([0, 0]);
});

test("has one page over the other on a phone, whose home page takes a new job only in the panel for it", async () => {
  const app = await start({}, { platform: "ios", width: 390, height: 844 });
  await app.waitFor("id:job-stock >> text:Needs your answer");
  expect([app.count("id:sidebar"), app.count("role:textbox"), app.count("role:button[New job]")]).toEqual([0, 0, 1]);
  expect(app.layout("id:job-stock")!.height).toBeGreaterThanOrEqual(44);
  await app.longPress("id:job-stock");
  await app.waitFor("role:button[Delete]");
});

test("names the open conversation at the top of a computer's window, with what can be done with it and the way to a new one", async () => {
  const plan = job("plan", "Weekly plan", { conversation: true });
  const saved: unknown[] = [];
  const app = await start({
    [`GET ${ORG}/jobs`]: { body: { mine: [plan], team: [] } satisfies JobList },
    [`PATCH ${ORG}/jobs/plan`]: ({ body }: { body?: string | null }) => { saved.push(JSON.parse(body!)); return { body: { ...plan, pinnedAt: "2026-12-21T08:00:00Z" } }; },
  });
  // The member's main chat can be neither renamed nor put away.
  await app.waitFor("text:This is chat.");
  expect(app.texts("id:top-bar")).toEqual(["Chat"]);
  expect(app.count("id:bar")).toBe(0);
  expect(top(app, "id:messages")).toBeGreaterThanOrEqual(app.layout("id:top-bar")!.height);
  await app.press("id:job-plan");
  await app.waitFor("text:This is plan.");
  await app.press("id:bar");
  await app.press("role:menuitem[Pin]");
  await app.waitUntil(() => saved.length > 0);
  expect(saved).toEqual([{ pinned: true }]);
  await app.press("id:bar-new");
  await app.waitFor("id:top-bar >> text:New chat");
  // It is new already, and the server knows nothing about it that could be changed.
  expect([app.count("id:bar-new"), app.count("id:bar")]).toEqual([0, 0]);
});

test("opens the search from the button beside the conversations", async () => {
  const app = await start();
  await app.press("id:find");
  await app.waitFor("id:search");
});

test("comes back from a doc to the place in the list, with the search and what was read", async () => {
  const docs = Array.from({ length: 50 }, (_, index) => ({ id: `d${index}`, title: `Report ${index}`, kind: index === 1 ? "site" as const : "doc" as const, creatorName: "Ann Lee", version: { createdAt: "2026-12-20T08:00:00Z" } }));
  let asked = 0;
  const app = await start({
    [`GET ${ORG}/docs*`]: ({ url }) => { asked++; return { body: { items: docs.filter(({ title }) => title.includes(new URL(url).searchParams.get("query") ?? "")), nextOffset: null, total: 50 } satisfies DocList }; },
  });
  await app.press("id:nav-docs");
  await app.waitFor("id:docs >> text:Report 40");
  await app.type("id:doc-search", "Report");
  await app.wait(600);
  await app.scroll("id:doc-row >> nth=20", 900);
  const y = app.layout("id:doc-row >> nth=20")!.y;
  await app.press("id:doc-row >> nth=20");
  await app.waitFor("id:doc");
  const before = asked;
  await app.press("id:doc >> role:button[Docs]");
  await app.waitFor("id:docs");
  expect(app.value("id:doc-search")).toBe("Report");
  await app.waitUntil(() => asked > before);
  expect(app.layout("id:doc-row >> nth=20")!.y).toBe(y);
  // Whoever comes from the sidebar starts anew.
  await app.press("id:nav-skills");
  await app.press("id:nav-docs");
  await app.waitFor("id:docs");
  expect(app.value("id:doc-search")).toBe("");
});

test("starts the docs anew after a doc that a conversation led to", async () => {
  const doc = (id: string, title: string) => ({ id, title, kind: "doc" as const, creatorName: "Ann Lee", version: { createdAt: "2026-12-20T08:00:00Z" } });
  const app = await start({
    [`GET ${ORG}/docs*`]: { body: { items: [doc("d1", "Report 1")], nextOffset: null, total: 1 } satisfies DocList },
    [`GET ${SERVER}/api/docs/week51`]: { body: { ...doc("week51", "Week 51 sales"), versions: [] } },
    [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: `Here is [Week 51](${SERVER}/p/week51).` }] }], pending: [], handled: ["hello"] } satisfies ChatHistory },
  });
  await app.press("id:nav-docs");
  await app.type("id:doc-search", "Report");
  await app.wait(600);
  await app.press("id:doc-row");
  await app.waitFor("id:doc >> text:Report 1");
  await app.press("id:job-plan");
  await app.press("text:Week 51 >> nth=0");
  await app.waitFor("id:doc >> text:Week 51 sales");
  await app.press("id:doc >> role:button[Back]");
  await app.press("id:nav-docs");
  await app.waitFor("id:docs");
  expect(app.value("id:doc-search")).toBe("");
});
