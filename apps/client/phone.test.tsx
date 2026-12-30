import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Goal, GoalList, Job, JobList, MemberContext } from "../../packages/protocol/src/api";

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
