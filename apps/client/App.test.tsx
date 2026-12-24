import { expect, open, test, type App } from "nsh/test";

import type { ConnectorAccount, ConnectorService, SlackStatus, WaitingRequests } from "../../packages/protocol/src/api";
import { clickMessage, promptAnswers } from "../../packages/protocol/src/web-chat";

const SERVER = "https://waka.test";
/** A request as the server writes it, with the IDs that a press answers. */
const approval = (id: string, title = "Schedule Morning stock check?", detail = "Every hour") =>
  `${title}  \n${detail}  \n\n1. Approve\n2. Deny\n\n${promptAnswers(id, ["approve", "deny"])}`;
const BATCH = "<!--waka-batch:ask.1-->\nSend 3 emails?\n\n- Ann, invoice 7\n- Ben, invoice 8\n- Cem, invoice 9\n\n1. Approve\n2. Deny";

type Entry = { id: string; role: "user" | "assistant"; text: string; files?: { url: string; filename: string }[] };
const assistant = (id: string, text: string): Entry => ({ id, role: "assistant", text });
const frame = (delta: string) => `data: ${JSON.stringify({ type: "text-delta", id: "r", delta })}\n\n`;

/** The web chat endpoint with a scripted reply: `POST` streams it in `parts` and history then holds it. A key starts with a capital, because an iPhone's English keyboard types one. */
function waka(history: Entry[], replies: Record<string, string[]> = {}, { drop = false } = {}) {
  const sent: string[] = [];
  const metadata: unknown[] = [];
  const handled: string[] = [];
  return {
    history, sent, metadata,
    network: {
      [`GET ${SERVER}/eve/v1/web*`]: () => ({
        body: { messages: history.map(({ id, role, text, files = [] }) => ({ id, role, parts: [...files.map((file) => ({ type: "file", ...file })), { type: "text", text }] })), pending: [], handled },
      }),
      [`POST ${SERVER}/eve/v1/web`]: (request: { body?: string | null }) => {
        const message = JSON.parse(request.body!).messages[0] as { id: string; parts: { text: string }[]; metadata?: unknown };
        const text = message.parts[0]!.text;
        const deltas = replies[text] ?? ["ok"];
        sent.push(text);
        metadata.push(message.metadata);
        history.push({ id: message.id, role: "user", text }, assistant(`reply:${message.id}:s:t`, deltas.join("")));
        handled.push(message.id);
        const [first = "", ...rest] = deltas;
        if (drop) return { error: "connection lost" };
        return { headers: { "content-type": "text/event-stream" }, body: frame(first), parts: rest.map((delta) => ({ body: frame(delta), delay: 1500 })) };
      },
    },
  };
}

// The platforms' test hosts follow the machine's languages otherwise.
const signedIn = { storage: { server: SERVER, token: "session.signature" }, localeSettings: { languages: ["en"] } };

/**
 * Presses Send. nsh measures a button and then taps that place. A phone's keyboard can rise in between, above all the first time, and take
 * Send with it. Only then does this press again: Send stands higher than before, and the words are still in the composer.
 */
async function send(app: App) {
  const top = () => app.layout("role:button[Send]")?.y ?? 0;
  const before = top();
  await app.press("role:button[Send]");
  if (app.value("id:composer") && top() < before) await app.press("role:button[Send]");
}

/**
 * Answers the app's questions from now on, each after 3 s. An iPhone ignores a tap on an alert that is still coming up. nsh waits for that, but
 * for 2 s at most, and then taps only once: on a slow machine the question stays on the screen.
 */
function answer(app: App, label: string) {
  // nsh waits for a promise here. Its types say so from 0.11 on.
  app.onDialog((() => new Promise((done) => setTimeout(() => done(label), 3000))) as unknown as () => string);
}

test("streams a reply and keeps the stored one", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")], { 你好: ["第一段，", "第二段。"] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "你好");
  await send(app);
  await app.waitFor("text:第一段，");
  await app.waitFor("text:第一段，第二段。");
  await app.waitFor("role:button[Send]");
  expect(server.sent).toEqual(["你好"]);
});

test("makes room for the conversation once there is one, with the lists in its menu", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")]);
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.waitFor("text:Hi, I'm Waka.");
  // A wide window has them in its sidebar.
  if (app.texts().includes("Chat")) return;
  expect(app.count("role:button[Menu]")).toBe(0);
  await app.type("id:composer", "Report");
  await app.waitFor("role:button[Menu]");
  await send(app);
  await app.waitFor("text:ok");
  await app.press("role:button[Menu]");
  await app.press("text:Docs");
  await app.waitFor("role:button[Close]");
});

test("does not send again when the connection drops", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")], { Report: ["The report is ready."] }, { drop: true });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("text:The report is ready.");
  expect(server.sent).toEqual(["Report"]);
});

test("gives the words back when the server did not take them", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")]);
  const app = await open("./App.tsx", { ...signedIn, network: { ...server.network, [`POST ${SERVER}/eve/v1/web`]: { status: 503 } } });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("role:alert");
  expect(app.value("id:composer")).toBe("Report");
});

test("says when Stop did not work, for as long as Waka goes on", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")], { Report: ["Working on ", "the report."] });
  const app = await open("./App.tsx", { ...signedIn, network: { ...server.network, [`DELETE ${SERVER}/eve/v1/web*`]: { status: 503 } } });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "Report");
  await send(app);
  await app.press("role:button[Stop]");
  await app.waitFor("text:Couldn't stop. Try again.");
  await app.waitFor("text:Working on the report.");
  await app.waitFor("role:alert", { state: "gone" });
});

test("shows the files of both sides, and reads a picture with the app's own session", async () => {
  const upload = (name: string) => ({ url: `/api/orgs/org/uploads/${"b".repeat(24)}/${name}`, filename: name });
  const report = `${SERVER}/api/orgs/org/files/${"a".repeat(64)}/report.pdf`;
  const server = waka([
    { id: "sent", role: "user", text: "", files: [upload("shelf.png"), upload("order.xlsx")] },
    assistant("reply", `The [report](${report}) is ready. Its link is \`[code](${report.replace("report", "code")})\`.\n\n[report.pdf](${report})`),
  ]);
  const sessions: (string | undefined)[] = [];
  const app = await open("./App.tsx", {
    ...signedIn, network: {
      ...server.network,
      [`GET ${SERVER}${upload("shelf.png").url}`]: ({ headers }: { headers: Record<string, string> }) => {
        sessions.push(Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization")?.[1]);
        return { status: 404, body: "" };
      },
    } as typeof server.network,
  });
  // A picture that cannot be shown is still a file to open.
  await app.waitFor("text:shelf.png");
  await app.press("text:order.xlsx");
  await app.press("text:report.pdf");
  expect(sessions).toEqual(["Bearer session.signature"]);
  expect(app.openedUrls()).toEqual([SERVER + upload("order.xlsx").url, report]);
  expect(app.texts()).not.toContain("code.pdf");
  // The line that the server adds for a sent file would only repeat it.
  expect(app.texts().filter((text) => text === "report.pdf").length).toBe(1);
});

test("opens a linked doc in the app, and a site in the browser", async () => {
  const server = waka([assistant("reply", `Here are [Week 51](${SERVER}/p/week51?version=2) and [Store board](${SERVER}/p/board).`)]);
  const doc = (id: string, title: string, kind: string) => ({ body: { id, title, kind, version: { number: 2, createdAt: "2026-12-20T08:00:00Z" } } });
  const app = await open("./App.tsx", {
    ...signedIn, network: {
      ...server.network,
      [`GET ${SERVER}/api/docs/week51?version=2`]: doc("week51", "Week 51 sales", "doc"),
      [`GET ${SERVER}/api/docs/board`]: doc("board", "Store board", "site"),
    } as typeof server.network,
  });
  await app.press("text:Store board >> nth=1");
  expect(app.openedUrls()).toEqual([`${SERVER}/p/board`]);
  await app.press("text:Week 51 >> nth=0");
  await app.waitFor("id:doc");
  await app.waitFor("text:Week 51 sales");
  await app.press("role:button[Back]");
  await app.waitFor("text:Here are Week 51 and Store board.");
  expect(app.openedUrls().length).toBe(1);
});

test("sends another message while Waka still works", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")], { Report: ["Working on ", "the report."], Shorter: ["The short report."] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("role:button[Stop]");
  await app.type("id:composer", "Shorter");
  await send(app);
  await app.waitFor("text:The short report.");
  await app.waitFor("role:button[Stop]", { state: "gone" });
  expect(server.sent).toEqual(["Report", "Shorter"]);
});

test("answers the request on the card by its ID and shows the decision there", async () => {
  const approve = clickMessage("stock", "Approve");
  const server = waka([assistant("ask", approval("stock"))], { [approve]: ["The stock check is scheduled."] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.press("role:button[Approve]");
  await app.waitFor("text:The stock check is scheduled.");
  await app.waitFor("id:decision");
  await app.waitFor("text:Approved");
  await app.waitFor("role:button[Approve]", { state: "gone" });
  expect(server.sent).toEqual([approve]);
  expect(server.metadata).toEqual([{ answer: { interactionId: "stock", optionId: "approve" } }]);
  expect(app.texts().some((text) => text.includes("waka:answer") || text.includes("waka-answers"))).toBe(false);
});

test("shows the newer request when another device already answered this one", async () => {
  const server = waka([assistant("ask", approval("stock"))]);
  const app = await open("./App.tsx", {
    ...signedIn, network: { ...server.network, [`POST ${SERVER}/eve/v1/web`]: { status: 409 } },
  });
  await app.waitFor("role:button[Approve]");
  server.history.push({ id: "phone", role: "user", text: clickMessage("stock", "Approve") }, assistant("next", approval("report", "Delete the report?")));
  await app.press("role:button[Approve]");
  await app.waitFor("text:Delete the report?");
  await app.waitFor("role:button[Approve]");
  expect(app.count("role:alert")).toBe(0);
});

test("keeps a scheduled run's question open when other messages follow it", async () => {
  const id = `run-${"c".repeat(32)}`;
  const go = clickMessage(id, "Continue");
  const server = waka([
    assistant(id, `Stock check\n3 steps done.\nThis task reached its time limit. Continue?\n1. Continue\n2. Stop here\n\n${promptAnswers(id, ["continue", "stop-here"])}`),
    assistant("later", "The price watch found nothing new."),
  ], { [go]: ["The stock check is done."] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.press("role:button[Continue]");
  await app.waitFor("text:The stock check is done.");
  await app.waitFor("id:decision");
  expect(server.metadata).toEqual([{ answer: { interactionId: id, optionId: "continue" } }]);
  // The card shows the choice, so the conversation does not repeat it as the person's words.
  expect(app.texts().filter((text) => text === "Continue").length).toBe(1);
});

test("answers each file comment's request with its own card, however the conversation went on", async () => {
  const card = (id: string, file: string) => assistant(id,
    `Comment in “${file}”\n\nI need your approval to go on.\n\nRename ${file}?  \nNew name: ${file} 2027\n\n1. Approve\n2. Deny\n\n${promptAnswers(id, ["approve", "deny"]).replace("waka-answers", "waka-comment-waiting")}`);
  const server = waka([card("plan", "Plan"), card("budget", "Budget"), { id: "asked", role: "user", text: "Anything new?" }, assistant("said", "Nothing new.")],
    { [clickMessage("plan", "Approve")]: ["The plan is renamed."] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.waitFor("text:2 things need your OK");
  // Words go to the conversation, so they cannot change what the comment asked for.
  expect(app.count("role:button[Change it]")).toBe(0);
  // The latest comes first. The other one is a press away.
  await app.waitFor("id:approval >> text:Comment in “Budget”");
  await app.press("text:Rename Plan?");
  await app.waitFor("id:approval >> text:Comment in “Plan”");
  await app.press("role:button[Approve]");
  await app.waitFor("text:The plan is renamed.");
  expect(server.metadata).toEqual([{ answer: { interactionId: "plan", optionId: "approve" } }]);
  await app.waitFor("id:approval >> text:Comment in “Budget”");
  // Each card says how it ended, and the other one has not.
  await app.waitFor("text:Approved");
  expect(app.texts()).not.toContain("No longer needed");
  // The card shows the choice, so the conversation does not repeat it as the person's words.
  expect(app.texts().filter((text) => text === "Approve").length).toBe(1);
  expect(app.texts().some((text) => text.includes("waka-"))).toBe(false);
});

test("keeps the choice a person pressed in the conversation", async () => {
  const question = `Which report?\n\n1. Sales\n2. Stock\n\n${promptAnswers("which", ["sales", "stock"])}`;
  const server = waka([assistant("ask", question)], { [clickMessage("which", "Stock")]: ["Here is the stock report."] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.press("role:button[Stock]");
  await app.waitFor("text:Here is the stock report.");
  await app.waitFor("id:decision");
  expect(app.count("role:button[Sales]")).toBe(0);
  expect(server.metadata).toEqual([{ answer: { interactionId: "which", optionId: "stock" } }]);
});

test("answers a request in words instead of with its card", async () => {
  const server = waka([assistant("ask", approval("stock"))], { "每两小时一次": [approval("again", undefined, "Every 2 hours")] });
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.press("role:button[Change it]");
  await app.type("id:composer", "每两小时一次");
  await send(app);
  await app.waitFor("text:Every 2 hours");
  await app.waitFor("role:button[Approve]");
  expect(server.sent).toEqual(["每两小时一次"]);
});

test("sends only the chosen items of a batch", async () => {
  const server = waka([assistant("ask", BATCH)]);
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.press("role:checkbox[Ben, invoice 8]");
  await app.press("role:button[Send selected (2)]");
  await app.waitFor("text:ok");
  expect(server.metadata).toEqual([{
    answer: { interactionId: "1", optionId: "approve" }, batchInteraction: "ask.1", batchSelection: "1,3",
    batchPreview: JSON.stringify(["Send 3 emails?", ["Ann, invoice 7", "Ben, invoice 8", "Cem, invoice 9"]]),
  }]);
});

test("shows what a batch of files has in common once, and approves the terms as the server wrote them", async () => {
  const heading = "Write 2 files to acme/site?\nCreate · Branch: main · File contents hidden";
  const server = waka([assistant("ask", `<!--waka-batch:ask.2-->\n${heading}\n\n- about\\_us.html\n- index.html\n\n1. Approve\n2. Deny`)]);
  const app = await open("./App.tsx", { ...signedIn, network: server.network });
  await app.waitFor("text:Write 2 files to acme/site?");
  expect(app.texts()).toContain("Create · Branch: main · File contents hidden");
  await app.press("role:checkbox[index.html]");
  await app.press("role:button[Write selected files (1)]");
  await app.waitFor("text:ok");
  expect(server.metadata).toEqual([{
    answer: { interactionId: "2", optionId: "approve" }, batchInteraction: "ask.2", batchSelection: "1",
    batchPreview: JSON.stringify([heading, ["about\\_us.html", "index.html"]]),
  }]);
});

const REQUESTS = `${SERVER}/eve/v1/web/requests`;
const invite = (key: string, text = "Send this invitation?\nTo: supplier@example.test") =>
  ({ key, platform: "telegram", text, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] }) satisfies WaitingRequests["items"][number];

/** A conversation, and what waits in the person's Telegram chat. `answer` is the server's reply to a press. */
async function openWithRequests(items: ReturnType<typeof invite>[], answer: (key: string) => number) {
  const server = waka([assistant("hello", "Hi, I'm Waka.")]);
  const asked: unknown[] = [];
  const app = await open("./App.tsx", {
    ...signedIn, network: {
      // Before the conversation's own address, whose pattern covers this one too.
      [`GET ${REQUESTS}`]: () => ({ body: { items } }),
      [`POST ${REQUESTS}`]: (request: { body?: string | null }) => {
        const body = JSON.parse(request.body!) as { key: string };
        asked.push(body);
        return { status: answer(body.key), body: "" };
      },
      ...server.network,
    } as typeof server.network,
  });
  await app.waitFor("text:From Telegram");
  // A card that has just appeared takes no press.
  await app.wait(800);
  return { app, server, asked };
}

test("answers a request from Telegram there, and keeps the card until the server drops it", async () => {
  const items = [invite("first"), invite("second", "Delete the old report?")];
  const { app, server, asked } = await openWithRequests(items, () => 202);
  await app.waitFor("text:To: supplier@example.test");
  await app.press("role:button[Deny]");
  expect(app.texts()).toContain("Send this invitation?");
  items.shift();
  // The second tap of a double tap would land on the next request.
  await app.waitUntil(() => app.texts().includes("Delete the old report?") && !app.enabled("role:button[Approve]"));
  await app.waitUntil(() => app.enabled("role:button[Approve]"));
  await app.waitFor("text:Reply is in Telegram");
  expect(asked).toEqual([{ key: "first", optionId: "deny" }]);
  // Nothing of it is said in this conversation.
  expect(server.sent).toEqual([]);
});

test("says when a request from another app was answered elsewhere, and when an answer did not go through", async () => {
  const items = [invite("first"), invite("second", "Delete the old report?")];
  const { app } = await openWithRequests(items, (key) => {
    if (key === "second") return 503;
    items.shift();
    return 409;
  });
  await app.press("role:button[Approve]");
  await app.waitFor("text:Already answered");
  await app.waitFor("text:Delete the old report?");
  await app.wait(800);
  await app.press("role:button[Approve]");
  await app.waitFor("role:alert");
  expect(app.texts()).toContain("Delete the old report?");
});

test("leaves a request from another app for later, and offers no choice where only that app has it", async () => {
  const { app } = await openWithRequests([{ ...invite("batch", "Send 2 emails?\n- Ann\n- Ben"), options: [] }], () => 409);
  await app.waitFor("text:Answer this in Telegram.");
  expect(app.count("role:button[Approve]")).toBe(0);
  await app.press("role:button[Later]");
  await app.waitFor("text:From Telegram", { state: "gone" });
  await app.waitFor("id:composer");
  await app.press("id:face");
  await app.waitFor("text:From Telegram");
});

test("pauses a scheduled task, and puts the switch back when the server refuses", async () => {
  const server = waka([assistant("hello", "Hi, I'm Waka.")]);
  const asked: unknown[] = [];
  const app = await open("./App.tsx", {
    ...signedIn,
    network: {
      ...server.network,
      [`GET ${SERVER}/api/me/context`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods" }] } },
      [`GET ${SERVER}/api/orgs/org/reminders`]: { body: { items: [
        { id: "stock", title: "Stock check", status: "active", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5] } },
        { id: "old", title: "Finished task", status: "completed", canManage: true, schedule: { kind: "once", at: "2026-01-01T09:00" } },
      ] } },
      [`PATCH ${SERVER}/api/orgs/org/reminders/stock`]: (request: { body?: string | null }) => {
        asked.push(JSON.parse(request.body!));
        return asked.length === 1 ? { body: {} } : { status: 403, body: {} };
      },
    },
  });
  await app.waitFor("text:Green Foods");
  await app.press("role:button[Scheduled]");
  await app.waitFor("text:18:00");
  expect(app.texts()).not.toContain("Finished task");
  await app.press("role:switch[Stock check]");
  await app.press("role:switch[Stock check]");
  await app.waitFor("text:Couldn't save the change");
  expect(asked).toEqual([{ status: "paused" }, { status: "active" }]);
});

test("a member pauses a team's task after a question, because only others can turn it on again", async () => {
  const asked: unknown[] = [];
  const app = await openList("Scheduled", {
    [`GET ${SERVER}/api/orgs/org/reminders`]: { body: { items: [
      { id: "stock", title: "Stock check", status: "active", visibility: "org", canManage: false, schedule: { kind: "interval", everyMinutes: 60 } },
      { id: "price", title: "Price watch", status: "paused", visibility: "org", canManage: false, schedule: { kind: "interval", everyMinutes: 60 } },
    ] } },
    [`PATCH ${SERVER}/api/orgs/org/reminders/stock`]: (request: { body?: string | null }) => { asked.push(JSON.parse(request.body!)); return { body: {} }; },
  });
  await app.waitFor("text:Price watch");
  expect(app.enabled("role:switch[Price watch]")).toBe(false);
  app.onDialog(() => "Cancel");
  await app.press("role:switch[Stock check]");
  expect(asked).toEqual([]);
  app.onDialog(() => "Pause");
  await app.press("role:switch[Stock check]");
  await app.waitUntil(() => !app.enabled("role:switch[Stock check]"));
  expect(asked).toEqual([{ status: "paused" }]);
});

test("moves to another team and starts over with its conversation", async () => {
  let team = "org";
  const app = await open("./App.tsx", {
    ...signedIn, network: {
      [`GET ${SERVER}/eve/v1/web`]: () => ({ body: { messages: [{ id: `hello-${team}`, role: "assistant", parts: [{ type: "text", text: `Hi from ${team}.` }] }] } }),
      [`GET ${SERVER}/api/me/context`]: () => ({ body: { orgId: team, organizations: [{ id: "org", name: "Green Foods" }, { id: "other", name: "Blue Drinks" }] } }),
      [`POST ${SERVER}/api/auth/organization/set-active`]: (request) => { team = JSON.parse(request.body!).organizationId; return { body: {} }; },
    },
  });
  await app.waitFor("text:Hi from org.");
  await app.press("text:Green Foods");
  await app.press("role:menuitemradio[Blue Drinks]");
  await app.waitFor("text:Hi from other.");
  await app.waitFor("text:Blue Drinks");
  expect(app.texts()).not.toContain("Hi from org.");
});

const TEAM = {
  [`GET ${SERVER}/api/me/context`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods" }] } },
  [`GET ${SERVER}/api/orgs/org/members`]: { body: { members: [{ role: "member", user: { name: "Ben" } }, { role: "admin", user: { name: "Ann" } }] } },
};
const TELEGRAM = `${SERVER}/api/orgs/org/channels/telegram`;
const SLACK = `${SERVER}/api/orgs/org/channels/slack`;
const slack = (changes = {}) => ({ configured: true, connected: false, workspaceName: null, canManage: true, installUrl: "/api/orgs/org/channels/slack/install", openUrl: null, ...changes }) satisfies SlackStatus;
const TEAMS = `${SERVER}/api/orgs/org/channels/teams`;
const CODE = "a".repeat(32);
const QR = "data:image/png;base64,iVBORw0KGgo=";
/** A deployment without any chat app. Each test sets up the ones it is about. */
const NO_APPS = {
  [`GET ${SLACK}`]: { body: slack({ configured: false }) },
  [`GET ${TEAMS}`]: { body: { configured: false, connected: false, installed: false, canManage: true, chatUrl: null } },
  ...Object.fromEntries(["telegram", "whatsapp", "imessage"].map((id) => [`GET ${SERVER}/api/orgs/org/channels/${id}`, { body: { available: false, linked: false, openUrl: null, pendingUntil: null } }])),
};

/** Opens a list from the phone's home, or from the sidebar of a wide window. */
async function openList(name: string, network: Record<string, unknown>) {
  const server = waka([assistant("hello", "Hi, I'm Waka.")]);
  const app = await open("./App.tsx", { ...signedIn, network: { ...server.network, ...TEAM, ...network } as typeof server.network });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.press(`role:button[${name}]`);
  return app;
}
const openChatApps = (network: Record<string, unknown>) => openList("Chat apps", { ...NO_APPS, ...network });

test("connects Telegram once the server says so, and disconnects it after asking", async () => {
  let linked = false;
  let pendingUntil: string | null = null;
  const app = await openChatApps({
    [`GET ${TELEGRAM}`]: () => ({ body: { available: true, linked, openUrl: linked ? "https://t.me/WakaBot" : null, pendingUntil } }),
    [`POST ${TELEGRAM}?from=app`]: () => {
      pendingUntil = new Date(Date.now() + 600_000).toISOString();
      return { body: { link: `https://t.me/WakaBot?start=${CODE}`, qrImage: "data:image/png;base64,iVBORw0KGgo=", expiresAt: pendingUntil } };
    },
    [`DELETE ${TELEGRAM}`]: () => { linked = false; return { body: { linked: false, openUrl: null } }; },
    [`GET ${SLACK}`]: { body: slack({ configured: false }) },
  });
  await app.press("role:button[Connect Telegram]");
  await app.waitFor("role:button[Open Telegram]");
  expect(app.texts()).not.toContain("Connected");
  linked = true;
  await app.waitFor("text:Connected", { timeout: 6000 });
  expect(app.count("role:button[Connect Slack]")).toBe(0);
  answer(app, "Cancel");
  await app.press("role:button[Disconnect Telegram]");
  // The button takes no press until the question has left the screen.
  await app.waitUntil(() => app.enabled("role:button[Disconnect Telegram]"));
  expect(linked).toBe(true);
  answer(app, "Disconnect");
  await app.press("role:button[Disconnect Telegram]");
  await app.waitFor("role:button[Connect Telegram]");
  expect(linked).toBe(false);
  // A slow machine may need more than the usual 30 s for two answers.
}, 60_000);

test("asks for a new Telegram link when another screen replaced this one", async () => {
  let pendingUntil: string | null = null;
  const app = await openChatApps({
    [`GET ${TELEGRAM}`]: () => ({ body: { available: true, linked: false, openUrl: null, pendingUntil } }),
    [`POST ${TELEGRAM}?from=app`]: () => {
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      pendingUntil = new Date(Date.now() + 700_000).toISOString();
      return { body: { link: `https://t.me/WakaBot?start=${CODE}`, qrImage: "data:image/png;base64,iVBORw0KGgo=", expiresAt } };
    },
    [`GET ${SLACK}`]: { body: slack({ configured: false }) },
  });
  await app.press("role:button[Connect Telegram]");
  await app.waitFor("text:That link expired. Connect again.", { timeout: 6000 });
  await app.waitFor("role:button[Connect Telegram]");
});

test("an admin installs Slack in the browser and then adds channels", async () => {
  let connected = false;
  const joined: unknown[] = [];
  const app = await openChatApps({
    [`GET ${TELEGRAM}`]: { body: { available: false, linked: false, openUrl: null, pendingUntil: null } },
    [`GET ${SLACK}`]: () => ({ body: slack(connected ? { connected, workspaceName: "Green Foods HQ" } : {}) }),
    [`GET ${SLACK}/join`]: { body: { missingScope: false, channels: [
      { id: "C0001", name: "general", isMember: true, isExternal: false },
      { id: "C0002", name: "sales", isMember: false, isExternal: false },
      { id: "C0003", name: "partner", isMember: false, isExternal: true },
    ] } },
    [`POST ${SLACK}/join`]: (request: { body?: string | null }) => {
      joined.push(JSON.parse(request.body!));
      return { body: { joined: ["C0002"], alreadyIn: [], failed: [], missingScope: false } };
    },
  });
  await app.press("role:button[Connect Slack]");
  await app.waitFor("text:Finish in your browser, then come back");
  connected = true;
  await app.waitFor("text:#sales", { timeout: 6000 });
  expect(app.texts()).not.toContain("#partner");
  await app.press("role:checkbox[#sales]");
  await app.press("role:button[Add Waka (1)]");
  await app.waitFor("text:Connected to Green Foods HQ");
  expect(joined).toEqual([{ channelIds: ["C0002"] }]);
});

test("a member sees who can connect Slack", async () => {
  const app = await openChatApps({
    [`GET ${TELEGRAM}`]: { status: 503, body: { error: "telegram_setup_failed" } },
    [`GET ${SLACK}`]: { body: slack({ canManage: false, installUrl: null }) },
  });
  await app.waitFor("text:Ask Ann to connect it");
  expect(app.count("role:button[Connect Slack]")).toBe(0);
  await app.waitFor("text:Couldn't load this");
  // What the server has not set up is named without a way to connect it. Telegram, which could not be read, is not one of them.
  const unset = app.texts().slice(app.texts().indexOf("Not set up yet"));
  expect(unset).toContain("WhatsApp");
  expect(unset).not.toContain("Telegram");
  expect(app.count("role:button[Connect WhatsApp]")).toBe(0);
});

test("links iMessage and WhatsApp with their own codes", async () => {
  const IMESSAGE = `${SERVER}/api/orgs/org/channels/imessage`;
  const WHATSAPP = `${SERVER}/api/orgs/org/channels/whatsapp`;
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  let handle: string | null = null;
  const app = await openChatApps({
    [`GET ${IMESSAGE}`]: () => ({ body: { available: true, linked: !!handle, handle, openUrl: null, pendingUntil: expiresAt } }),
    // The admin hands out the number, so the code comes without a link.
    [`POST ${IMESSAGE}?from=app`]: { body: { code: "IMSG-0123-4567-89AB-CDEF", expiresAt } },
    [`GET ${WHATSAPP}`]: { body: { available: true, linked: false, openUrl: null, pendingUntil: expiresAt } },
    [`POST ${WHATSAPP}?from=app`]: { body: { link: "https://evil.test/15550100?text=code", qrImage: QR, expiresAt } },
  });
  await app.press("role:button[Connect iMessage]");
  await app.waitFor("text:IMSG-0123-4567-89AB-CDEF");
  handle = "ann@example.test";
  await app.waitFor("text:Connected to ann@example.test", { timeout: 6000 });
  // A link to anywhere but WhatsApp is not one the server builds.
  await app.press("role:button[Connect WhatsApp]");
  await app.waitFor("text:Couldn't connect WhatsApp. Try again.");
});

test("an admin sees that Teams still needs the app after signing in to Microsoft", async () => {
  let step = 0;
  const app = await openChatApps({
    [`GET ${TEAMS}`]: () => ({ body: { configured: true, connected: step > 0, installed: step > 1, canManage: true, chatUrl: "https://teams.microsoft.com/l/chat/0/0?users=28:app" } }),
  });
  await app.press("role:button[Connect Microsoft Teams]");
  await app.waitFor("text:Finish in your browser, then come back");
  step = 1;
  await app.waitFor("role:button[Continue setup Microsoft Teams]", { timeout: 6000 });
  step = 2;
  await app.waitFor("role:button[Open Microsoft Teams]", { timeout: 6000 });
  expect(app.texts()).toContain("Connected");
});

const CONNECTORS = `${SERVER}/api/orgs/org/connectors`;
const service = (id: string, displayName: string, accounts = {}, searchAliases: string[] = []) =>
  ({ service: id, displayName, iconUrl: null, description: `${displayName} data`, searchAliases, accounts: { active: 0, reconnecting: 0, expired: 0, ...accounts } }) satisfies ConnectorService;
const card = (displayName: string, modes: string[], fields = {}) => ({ displayName, modes, apiKeyLabel: null, apiKeyFields: [], customFields: [], ...fields });
const account = (changes = {}) => ({ id: "conn", label: "Ann's Gmail", accessScope: "personal", sharedBy: null, canManage: true, status: "active", ...changes }) satisfies ConnectorAccount;
const catalog = (services: unknown[], canManage = true) => ({ body: { runtime: "ready", canManage, services } });

test("finds a service, signs in to it in the browser and shows the account the server confirms", async () => {
  let accounts: unknown[] = [];
  const started: unknown[] = [];
  const app = await openList("Integrations", {
    [`GET ${CONNECTORS}`]: catalog([service("shopify", "Shopify"), service("gmail", "Gmail", {}, ["email"]), service("notion", "Notion", { active: 1 })]),
    [`GET ${CONNECTORS}/gmail/accounts`]: () => ({ body: { canManage: true, service: card("Gmail", ["oauth"]), accounts } }),
    [`POST ${CONNECTORS}/gmail/oauth?from=app`]: (request: { body?: string | null }) => {
      started.push(JSON.parse(request.body!));
      return { body: { authorizationUrl: "https://connector.test/sign-in", connectionId: "conn" } };
    },
  });
  await app.waitFor("text:Shopify");
  // What is connected comes first, and the rest keeps the server's order.
  expect(app.texts().filter((text) => ["Shopify", "Gmail", "Notion"].includes(text))).toEqual(["Notion", "Shopify", "Gmail"]);
  await app.type("id:connector-search", "EMAIL");
  await app.waitFor("text:Shopify", { state: "gone" });
  await app.press("id:service-gmail");
  await app.press("role:radio[Whole team]");
  await app.press("role:button[Continue to Gmail]");
  await app.waitFor("text:Finish in your browser, then come back");
  expect(started).toEqual([{ scope: "team" }]);
  accounts = [account({ id: "other", label: "Another account" })];
  await app.wait(3000);
  // Another account of the service is not the one this sign-in is for.
  expect(app.texts()).toContain("Finish in your browser, then come back");
  accounts = [account({ accessScope: "team" }), ...accounts];
  await app.waitFor("text:Ann's Gmail", { timeout: 6000 });
  await app.waitFor("role:button[Add another account]");
});

test("connects with a key only once every required field is filled, and keeps it when the service refuses", async () => {
  const saved: unknown[] = [];
  const app = await openList("Integrations", {
    [`GET ${CONNECTORS}`]: catalog([service("shop", "Shop")], false),
    [`GET ${CONNECTORS}/shop/accounts`]: () => ({ body: {
      canManage: false, accounts: saved.length > 1 ? [account({ label: "Ann's Shop" })] : [],
      service: card("Shop", ["api_key"], { apiKeyLabel: "Shop key", apiKeyFields: [{ key: "domain", label: "Domain", required: true, secret: false }, { key: "note", label: "Note", required: false, secret: false }] }),
    } }),
    [`POST ${CONNECTORS}/shop/api-key?from=app`]: (request: { body?: string | null }) => {
      saved.push(JSON.parse(request.body!));
      return saved.length === 1 ? { status: 400, body: { error: "credential_rejected" } } : { body: { status: "active", connectionId: "conn" } };
    },
  });
  await app.press("id:service-shop");
  await app.type("label:Shop key", "secret");
  await expect(app.press("role:button[Connect]")).rejects.toThrow("disabled");
  // Only an admin may add an account for the whole team.
  expect(app.count("role:radio[Whole team]")).toBe(0);
  await app.type("label:Domain", "shop.test");
  await app.press("role:button[Connect]");
  await app.waitFor("text:The service didn't accept this. Check it and try again.");
  await app.press("role:button[Connect]");
  await app.waitFor("text:Ann's Shop");
  const sent = { apiKey: "secret", extra: { domain: "shop.test" }, scope: "personal" };
  expect(saved).toEqual([sent, sent]);
});

test("reconnects an expired account and says when the sign-in did not finish", async () => {
  let status = "expired";
  const started: unknown[] = [];
  const app = await openList("Integrations", {
    [`GET ${CONNECTORS}`]: catalog([service("gmail", "Gmail", { expired: 1 })]),
    [`GET ${CONNECTORS}/gmail/accounts`]: () => ({ body: { canManage: true, service: card("Gmail", ["oauth"]), accounts: [account({ status })] } }),
    [`POST ${CONNECTORS}/gmail/oauth?from=app`]: (request: { body?: string | null }) => {
      started.push(JSON.parse(request.body!));
      status = "reconnecting";
      return { body: { authorizationUrl: "https://connector.test/sign-in", connectionId: "conn" } };
    },
  });
  await app.press("id:service-gmail");
  await app.press("role:button[Reconnect Ann's Gmail]");
  await app.waitFor("text:Finish in your browser, then come back");
  expect(started).toEqual([{ connectionId: "conn" }]);
  status = "expired";
  await app.waitFor("text:That didn't work. Try again.", { timeout: 6000 });
  await app.waitFor("role:button[Reconnect Ann's Gmail]");
});
