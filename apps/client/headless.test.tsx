import { createHash } from "crypto";
import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Job, JobList, MemberContext, SignInMethods } from "../../packages/protocol/src/api";
import { alwaysOffer } from "../../packages/protocol/src/connector-always-approve";
import { clickMessage, promptAnswers } from "../../packages/protocol/src/web-chat";

// Headless only: the platforms' test hosts take no links and cannot leave the app.
const SERVER = "http://localhost:3000";
const TOKEN = "session.signature";
const METHODS = `GET ${SERVER}/api/auth/native-app/methods`;
const CONTEXT = `GET ${SERVER}/api/me/context?user`;
const hello = (text = "Hi, I'm Waka.") => ({ body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text }] }] } satisfies ChatHistory });
const context = (team?: { id: string; name: string }) =>
  ({ body: { orgId: team?.id ?? null, organizations: team ? [{ ...team, role: "admin" }] : [], user: { name: "Ann Lee", image: null } } satisfies MemberContext });

/** The member's own conversation, which a wide window shows beside the home page. */
async function chat(app: App) {
  await app.waitFor("id:ask");
  if (!app.count("id:composer")) await app.press("id:ask");
}

/** A server that signs in whoever brings the code. */
function signInServer() {
  const exchanged: { code: string; verifier: string }[] = [];
  return {
    exchanged,
    network: {
      [`POST ${SERVER}/api/auth/native-app/session`]: (request: { body?: string | null }) => {
        exchanged.push(JSON.parse(request.body!));
        return { headers: { "set-auth-token": TOKEN }, body: { ok: true } };
      },
      [`GET ${SERVER}/eve/v1/web`]: (request: { headers: Record<string, string> }) => request.headers.authorization === `Bearer ${TOKEN}` ? hello() : { status: 401 },
    },
  };
}

test("signs in the way the person picks, with the link that answers its own request", async () => {
  const { exchanged, network } = signInServer();
  const app = await open("./App.tsx", { network: { [METHODS]: { body: { methods: ["slack", "google", "email"], legal: { terms: null, privacy: null } } satisfies SignInMethods }, ...network } });
  await app.press("role:button[Continue with Email]");
  const page = new URL(app.openedUrls()[0]!);
  expect(page.origin + page.pathname).toBe(`${SERVER}/native-sign-in`);
  expect(page.searchParams.get("method")).toBe("email");

  await app.openWithUrl("waka://signed-in?code=forged&state=forged");
  expect(exchanged).toEqual([]);

  await app.openWithUrl(`waka://signed-in?code=issued&state=${page.searchParams.get("state")}`);
  await chat(app);
  await app.waitFor("text:Hi, I'm Waka.");
  expect(exchanged.length).toBe(1);
  expect(exchanged[0]!.code).toBe("issued");
  const digest = createHash("sha256").update(exchanged[0]!.verifier).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect(page.searchParams.get("challenge")).toBe(digest);
  expect(app.storage().token).toBe(TOKEN);
});

test("signs in with a link that starts the app again, once", async () => {
  const { exchanged, network } = signInServer();
  // A server that does not say how to sign in still has its own page for that.
  const closed = await open("./App.tsx", { network });
  await closed.press("role:button[Continue in your browser]");
  const urlScheme = `waka://signed-in?code=issued&state=${new URL(closed.openedUrls()[0]!).searchParams.get("state")}`;

  const app = await open("./App.tsx", { network, urlScheme, storage: closed.storage() });
  await chat(app);
  await app.waitFor("text:Hi, I'm Waka.");
  expect(exchanged.length).toBe(1);

  const { token: _, ...signedOut } = app.storage();
  const later = await open("./App.tsx", { network, urlScheme, storage: signedOut });
  await later.waitFor("text:Couldn't sign in. Try again.");
  expect(exchanged.length).toBe(1);
});

test("keeps a member without a team signed in, and goes on once a colleague's link has put them in one", async () => {
  let team: { id: string; name: string } | undefined;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: { [CONTEXT]: () => context(team), [`GET ${SERVER}/eve/v1/web`]: () => team ? hello() : { status: 401 } },
  });
  await app.waitFor("text:Hi Ann, where does your team chat?");
  expect(app.storage().token).toBe(TOKEN);
  await app.setLifecycle("background");
  team = { id: "org", name: "Green Foods" };
  await app.setLifecycle("active");
  await app.waitFor("id:ask", { timeout: 2000 });
});

test("makes a team for a member whose company does not use Slack or Teams", async () => {
  let team: { id: string; name: string } | undefined;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [CONTEXT]: () => context(team),
      [`POST ${SERVER}/api/auth/organization/create`]: (request) => {
        const { name, slug } = JSON.parse(request.body!) as { name: string; slug: string };
        expect(slug).toMatch(/^[a-z0-9]{12}$/);
        team = { id: "org", name };
        return { body: { id: "org" } };
      },
      [`POST ${SERVER}/api/auth/organization/set-active`]: { body: {} },
      [`GET ${SERVER}/eve/v1/web`]: hello(),
    },
  });
  await app.press("text:Somewhere else");
  await app.type("label:Team name", "Green Foods");
  await app.press("role:button[Create team]");
  await app.waitFor("id:team-pill >> text:Green Foods");
});

test("says what else a person can do when they come back from Slack without it", async () => {
  const app = await open("./App.tsx", { storage: { token: TOKEN }, network: { [CONTEXT]: context() } });
  await app.press("text:Slack");
  expect(app.openedUrls()).toEqual([`${SERVER}/api/slack/install?from=app`]);
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  // The server may need a moment to hear from Slack.
  expect(app.count("text:Slack isn't connected yet")).toBe(0);
  await app.waitFor("text:Slack isn't connected yet");
  await app.press("text:My admin has to approve it");
  await app.press("role:button[Copy message]");
  await app.waitFor("text:Waiting for your admin");
  // The app remembers that, however long the admin takes.
  expect(app.storage()["slack-asked"]).toBe("1");
});

test("reads the conversation again as soon as the person comes back or the computer wakes", async () => {
  let text = "Before.";
  const app = await open("./App.tsx", { storage: { token: TOKEN }, network: { [`GET ${SERVER}/eve/v1/web`]: () => hello(text) } });
  await chat(app);
  await app.waitFor("text:Before.");
  await app.setLifecycle("background");
  text = "While away.";
  await app.setLifecycle("active");
  await app.waitFor("text:While away.", { timeout: 2000 });
  text = "While asleep.";
  await app.wake();
  await app.waitFor("text:While asleep.", { timeout: 2000 });
});

test("goes on waiting for what Waka began before the app was opened, past the card it showed", async () => {
  const card = `Update the price?\n\n1. Approve\n2. Deny\n\n${promptAnswers("ask", ["approve", "deny"])}`;
  const messages: ChatHistory["messages"] = [
    { id: "price", role: "user", parts: [{ type: "text", text: "Lower the price" }] },
    { id: "reply:price:s:ask", role: "assistant", parts: [{ type: "text", text: card }] },
    { id: "press", role: "user", parts: [{ type: "text", text: clickMessage("ask", "Approve") }] },
  ];
  let running: ChatHistory["running"] = { messageId: "price", elapsedMs: 180_000 };
  const stops: string[] = [];
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [`GET ${SERVER}/eve/v1/web*`]: () => ({ body: { messages, running, pending: running ? ["price"] : [], handled: running ? [] : ["price"] } satisfies ChatHistory }),
      [`DELETE ${SERVER}/eve/v1/web*`]: (request: { url: string }) => { stops.push(new URL(request.url).searchParams.get("messageId")!); return { status: 503 }; },
    },
  });
  await chat(app);
  await app.waitFor("text:On it · 3 min");
  await app.wait(2000);
  await app.press("role:button[Stop]");
  await app.waitFor("text:Couldn't stop. Try again.");
  expect(stops).toEqual(["price"]);
  running = undefined;
  messages.push({ id: "reply:price:s:end", role: "assistant", parts: [{ type: "text", text: "It is lower now." }] });
  await app.waitFor("text:It is lower now.", { timeout: 6000 });
  expect(app.count("role:button[Stop]")).toBe(0);
});

test("counts a press when the conversation is read again before the finger lifts", async () => {
  const prompts = {
    "Stock": `Which report?\n\n1. Sales\n2. Stock\n\n${promptAnswers("ask", ["sales", "stock"])}`,
    "Always approve this tool": `<!--waka-always:session.ask-->  \nUpdate the price?  \n${alwaysOffer.en}\n\n1. Approve\n2. Always approve this tool\n3. Deny\n\n${promptAnswers("ask", ["approve", "always", "deny"])}`,
  };
  const pressed: string[] = [];
  for (const [option, text] of Object.entries(prompts)) {
    const app = await open("./App.tsx", {
      storage: { token: TOKEN },
      network: {
        [`GET ${SERVER}/eve/v1/web`]: () => hello(text),
        [`POST ${SERVER}/eve/v1/web`]: (request: { body?: string | null }) => {
          pressed.push(JSON.parse(request.body!).messages[0].metadata.answer.optionId);
          return { status: 503 };
        },
      },
    });
    await chat(app);
    // A click on a window in the background does the same: it brings the app to the front, which reads the conversation.
    await app.dragAndHold(`role:button[${option}]`, { x: 0, y: 0 });
    await app.wake();
    await app.drop();
    await app.wait(100);
  }
  expect(pressed).toEqual(["stock", "always"]);
});

test("keeps the days and the time a person picks while the jobs are read again", async () => {
  const stock: Job = {
    id: "stock", title: "Stock check", service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null,
    task: { id: "task", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5] }, channel: "web", room: null },
  };
  let reads = 0;
  const saved: unknown[] = [];
  const app = await open("./App.tsx", {
    storage: { token: TOKEN }, localeSettings: { languages: ["en"], hourCycle: "h23" },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }),
      [`GET ${SERVER}/eve/v1/web*`]: hello(),
      [`GET ${SERVER}/api/orgs/org/jobs`]: () => { reads++; return { body: { mine: [stock], team: [] } satisfies JobList }; },
      [`PATCH ${SERVER}/api/orgs/org/reminders/task`]: (request: { body?: string | null }) => { saved.push(JSON.parse(request.body!)); return { body: {} }; },
    },
  });
  await app.press("id:job-stock");
  await app.press("id:bar");
  await app.press("text:When it runs");
  await app.press("role:checkbox[Saturday]");
  await app.scroll("label:Hour", 43);
  const before = reads;
  await app.wake();
  await app.wait(100);
  expect(reads).toBeGreaterThan(before);
  await app.press("role:button[Save, 19:00]");
  expect(saved).toEqual([{ schedule: { kind: "weekly", time: "19:00", weekdays: [1, 2, 3, 4, 5, 6] } }]);
});
