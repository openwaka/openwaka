import { expect, open, test, type App } from "nsh/test";

import type {
  AccountDeletion, ConnectorAccount, ConnectorCatalog, ConnectorService, CustomApiList, DocList, DocRequest, DocRequestReply, Job, JobDetail, JobList, JobTask, McpServerList, MemberContext, MemberList, NewTask, Resent, SetupState, SignedInSites, SkillList, SlackPeople, SlackPerson, SlackStatus, TeamsStatus,
  TemplateList, WaitingRequests,
} from "../../packages/protocol/src/api";
import type { ChatUpload } from "../../packages/protocol/src/chat-upload-limits";
import { chatSignInMarkdown, chatSignInSettledMarkdown, clickMessage, docAccessMarker, promptAnswers, WEB_CHAT_INTRO } from "../../packages/protocol/src/web-chat";

const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
/** A request as the server writes it, with the IDs that a press answers. */
const approval = (id: string, title = "Schedule Morning stock check?", detail = "Every hour") =>
  `${title}  \n${detail}  \n\n1. Approve\n2. Deny\n\n${promptAnswers(id, ["approve", "deny"])}`;
/** The last one is written in paragraphs. */
const EMAILS = ["To: ann@shop.test — Invoice 7", "To: ben@shop.test — Invoice 8", "To: cem@shop.test — Invoice 9<br>Hi Cem,<br><br>Your \\<paid\\> copy — thank you."];
const BATCH = `<!--waka-batch:ask.1-->\nSend 3 emails?\n\n${EMAILS.map((email) => `- ${email}`).join("\n")}\n\n1. Approve\n2. Deny`;

type Entry = { issuedSignIn?: boolean; id: string; role: "user" | "assistant"; text: string; files?: { url: string; filename: string }[] };
type Request = { url: string; body?: string | null };
const bodyOf = (request: Request) => JSON.parse(request.body!) as Record<string, unknown>;
type Network = NonNullable<NonNullable<Parameters<typeof open>[1]>["network"]>;
const assistant = (id: string, text: string): Entry => ({ id, role: "assistant", text });
const frame = (delta: string) => `data: ${JSON.stringify({ type: "text-delta", id: "r", delta })}\n\n`;

/**
 * The member's conversations with scripted replies: `POST` streams one in parts and history then holds it. `jobs` are the conversations about
 * jobs. A key of `replies` starts with a capital, because an iPhone's English keyboard types one, and "*" answers everything else.
 */
function waka(history: Entry[], replies: Record<string, string[]> = {}, { drop = false, delay = 1500, jobs = {} as Record<string, Entry[]> } = {}) {
  const sent: string[] = [];
  const metadata: unknown[] = [];
  const handled: string[] = [];
  const place = (job: string | null) => !job || job === "chat" ? history : jobs[job] ??= [];
  return {
    history, jobs, sent, metadata,
    network: {
      [`GET ${SERVER}/eve/v1/web/requests`]: { body: { items: [] } },
      [`GET ${SERVER}/eve/v1/web*`]: ({ url }: Request) => ({ body: {
        messages: place(new URL(url).searchParams.get("conversation")).map(({ id, role, text, files = [], issuedSignIn }) => ({ id, role, metadata: { issuedSignIn }, parts: [...files.map((file) => ({ type: "file", ...file })), { type: "text", text }] })),
        pending: [], handled,
      } }),
      [`POST ${SERVER}/eve/v1/web`]: (request: Request) => {
        const { id: job, messages } = JSON.parse(request.body!) as { id: string; messages: { id: string; parts: ({ text: string } | { url: string; filename: string })[]; metadata?: { job?: { quiet?: boolean } } }[] };
        const [message] = messages;
        const text = message!.parts.map((part) => "text" in part ? part.text : "").join("");
        const files = message!.parts.flatMap((part) => "url" in part ? [{ url: part.url, filename: part.filename }] : []);
        const deltas = replies[text] ?? replies["*"] ?? ["ok"];
        sent.push(text);
        metadata.push(message!.metadata);
        // The app's own instruction for a job is not one of the person's words.
        if (!message!.metadata?.job?.quiet) place(job).push({ id: message!.id, role: "user", text, files });
        place(job).push(assistant(`reply:${message!.id}:s:t`, deltas.join("")));
        handled.push(message!.id);
        const [first = "", ...rest] = deltas;
        if (drop) return { error: "connection lost" };
        return { headers: { "content-type": "text/event-stream" }, body: frame(first), parts: rest.map((delta) => ({ body: frame(delta), delay })) };
      },
    },
  };
}

const slack = (changes: Partial<SlackStatus> = {}) => ({ configured: true, connected: false, workspaceName: null, connectedAt: null, canManage: true, installUrl: "/api/orgs/org/channels/slack/install", openUrl: null, ...changes }) satisfies SlackStatus;
const none = { active: 0, reconnecting: 0, expired: 0 };
/** The accounts are the member's own, unless `accounts` says otherwise. */
const service = (id: string, displayName: string, accounts = {}, searchAliases: string[] = [], categoryIds: string[] = []) =>
  ({ service: id, displayName, iconUrl: null, description: `${displayName} data`, searchAliases, categoryIds, accounts: { ...none, team: none, department: none, shared: none, personal: { ...none, ...accounts }, ...accounts } }) satisfies ConnectorService;
const catalog = (services: ConnectorService[], canManage = true, categories: ConnectorCatalog["categories"] = []) => ({ body: { runtime: "ready", canManage, categories, services } satisfies ConnectorCatalog });
const member = (name: string, role = "member") => ({ id: name, userId: name, role, createdAt: "2026-12-24T09:00:00Z", user: { name, email: `${name.split(" ")[0]!.toLowerCase()}@green.test`, image: null } }) satisfies MemberList["members"][number];

/** A team of three without any chat app or tool. Each test sets up what it is about. */
const TEAM = {
  [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
  [`GET ${ORG}/jobs`]: { body: { mine: [], team: [] } },
  [`GET ${ORG}/members`]: { body: { members: [member("Ann Lee", "admin"), member("Ben"), member("Cem")] } },
  [`GET ${ORG}/channels/slack`]: { body: slack({ configured: false }) },
  [`GET ${ORG}/channels/teams`]: { body: { configured: false, connected: false, installed: false, canManage: true, chatUrl: null } satisfies TeamsStatus },
  ...Object.fromEntries(["telegram", "whatsapp", "imessage"].map((id) => [`GET ${ORG}/channels/${id}`, { body: { available: false, linked: false, openUrl: null, pendingUntil: null } }])),
  [`GET ${ORG}/connectors`]: catalog([]),
};

/**
 * Opens the app where it starts: on the home page, or for a new member on the first update. The person reads English and
 * writes dates the German way, because the app's sentences must not mix the two. The platforms' test hosts follow the
 * machine's language and clock otherwise.
 */
async function openHome(network: object, storage: Record<string, string> = { "welcomed:org": "1" }, device: object = {}) {
  const app = await open("./App.tsx", {
    ...device,
    storage: { server: SERVER, token: "session.signature", ...storage }, locale: "de-DE", localeSettings: { languages: ["en"], hourCycle: "h23" },
    // The first route that matches answers, so a test's own come before the team's.
    network: { ...network, ...Object.fromEntries(Object.entries(TEAM).filter(([route]) => !(route in network))) } as Network,
  });
  // nsh knows what a page has a moment before an iPhone shows it, and until then a press fails. Such a press is made again. And when the
  // page over it begins to slide away, iOS 27 has the home page further left for a moment: a press measured then lands beside its target.
  const press = app.press.bind(app);
  app.press = async (target) => {
    await app.waitUntil(() => (app.layout("id:ask")?.x ?? 0) >= 0);
    for (const end = Date.now() + 5000; ;) {
      try { return await press(target); } catch (error) {
        if (Date.now() > end || !String(error).includes("no native view")) throw error;
        await app.wait(50);
      }
    }
  };
  await app.waitFor("welcomed:org" in storage ? "id:ask" : "id:updates");
  return app;
}

/** Opens the member's own conversation. A wide window shows it beside the home page. */
async function openChat(network: object) {
  const app = await openHome(network);
  if (!app.count("id:composer")) await app.press("id:ask");
  await app.waitFor("id:composer");
  return app;
}

const hello = () => waka([assistant("hello", "Hi, I'm Setall.")]);

/** A wide window, as a computer's, has the sidebar in place of a phone's home page. */
const wide = (app: App) => app.count("id:sidebar") > 0;

/**
 * Presses, and presses again if that did not show what it leads to at once. A panel of an iPhone that closed under a question of the system still
 * takes the presses for up to a quarter of a second after the question has left the screen. Nothing on the screen tells when that ends.
 */
async function pressFor(app: App, target: string, shown: string) {
  for (let tries = 1; ; tries++) {
    await app.press(target);
    try { return await app.waitFor(shown, { timeout: 2000 }); } catch (error) { if (tries === 3) throw error; }
  }
}

/** Opens the options of the open job again after a choice, which closes them. They cover its bar until they are gone: a menu on a computer, a sheet on a phone. */
async function optionsAgain(app: App) {
  for (const part of ["role:menuitem", "role:button[Close]", "role:button[Delete]"]) await app.waitFor(part, { state: "gone" });
  await pressFor(app, "id:bar", wide(app) ? "role:menuitem" : "role:button[Close]");
}

/** Waits until the list says this about a conversation. A row of the sidebar says it to a screen reader, and shows a dot at most. */
const rowSays = (app: App, id: string, text: string, options?: { timeout: number }) =>
  app.waitUntil(() => wide(app) ? Boolean(app.accessibility(`id:job-${id}`)?.name?.includes(text)) : app.count(`id:job-${id} >> text:${text}`) > 0, options);

/** Gives Setall a job of its own: in a wide window with the first message of a new chat, and on a phone in the panel behind New job. */
async function giveJob(app: App, words: string) {
  if (wide(app)) {
    await app.press("id:new-chat");
    await app.waitFor("id:job");
    await app.type("id:composer", words);
    return send(app);
  }
  await app.press("role:button[New job]");
  await app.type("id:new-job", words);
  await app.press("role:button[Give Setall a job]");
  // The panel covers the conversation until it has slid away.
  await app.waitFor("text:Morning update", { state: "gone" });
}

/** Opens the invitations, which a wide window has with the members of the team. */
async function openInvitations(app: App) {
  if (!wide(app)) return app.press("text:Invite your team");
  await app.press("id:team-pill");
  await app.waitFor("role:menuitem[Members and invitations]");
  await app.press("role:menuitem[Members and invitations]");
  await app.waitFor("id:team");
  await app.press("role:button[Invite people]");
}


/** Opens a page of the sidebar, or what the account panel of a phone leads to. */
async function openPlace(place: "apps" | "tools" | "docs" | "skills", name: string, network: object, device?: object) {
  const app = await openHome({ ...hello().network, ...network }, undefined, device);
  if (wide(app)) {
    await app.press(`id:nav-${place}`);
    return app;
  }
  await app.press("role:button[Your account]");
  await app.press(`text:${name}`);
  // The panel covers the page that it opened until it has slid away.
  await app.waitFor("text:Sign out", { state: "gone" });
  return app;
}
const openChatApps = (network: object) => openPlace("apps", "Chat apps", network);
const openTools = (network: object, device?: object) => openPlace("tools", "Tools", network, device);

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

/** Saves the days and the time, which on Android are in a dialog with a clock. */
const saveTime = (app: App, time: string) => app.press(["role:button[OK]", "role:button[Save]"].find((button) => app.count(button)) ?? `role:button[Save, ${time}]`);
/** They cover the page until they are gone. */
const timeClosed = (app: App) => app.waitFor("role:checkbox[Saturday]", { state: "gone" });

const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** What the server says when it has a file. */
function stored(url: string) {
  const name = new URL(url).searchParams.get("name")!;
  return { url: `/api/orgs/org/uploads/${"b".repeat(24)}/${name}`, filename: name, mediaType: "application/octet-stream", size: 3 } satisfies ChatUpload;
}

/** Adds the files of `onPick` to the message. A phone first asks whether they are photos. */
async function attach(app: App) {
  if (!app.count("id:attach")) return app.press("role:button[Add photos or files]");
  await app.press("id:attach");
  await app.press("role:menuitem[Files]");
}

/**
 * Answers the app's questions from now on, each after 3 s. An iPhone ignores a tap on an alert that is still coming up. nsh waits for that, but
 * for 2 s at most, and then taps only once: on a slow machine the question stays on the screen.
 */
function answer(app: App, label: string) {
  app.onDialog(() => new Promise((done) => setTimeout(() => done(label), 3000)));
}

/** Presses what asks first, and answers the question: a computer has it in a dialog of the app. */
async function pressAndAnswer(app: App, target: string, label: string) {
  answer(app, label);
  await app.press(target);
  if (app.count("role:alertdialog")) await app.press(`role:alertdialog >> role:button[${label}]`);
}

/** The switch for a day: a round box on a phone, and one of a row of buttons on a computer. */
const dayBox = (app: App, day: string) => `role:${wide(app) ? "button" : "checkbox"}[${day}]`;

test("streams a reply and keeps the stored one", async () => {
  // A slow phone still has to see the first part alone.
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { 你好: ["第一段，", "第二段。"] }, { delay: 4000 });
  const app = await openChat(server.network);
  await app.waitFor("text:Hi, I'm Setall.");
  await app.type("id:composer", "你好");
  await send(app);
  await app.waitFor("text:第一段，");
  await app.waitFor("text:第一段，第二段。");
  await app.waitFor("role:button[Send]");
  expect(server.sent).toEqual(["你好"]);
});

test("does not send again when the connection drops", async () => {
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { Report: ["The report is ready."] }, { drop: true });
  const app = await openChat(server.network);
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("text:The report is ready.");
  expect(server.sent).toEqual(["Report"]);
});

test("keeps the words and the files where they were written when the server did not take them, and gives them back to change them", async () => {
  const app = await openChat({ ...hello().network, [`POST ${ORG}/uploads*`]: ({ url }: Request) => ({ body: stored(url) }), [`POST ${SERVER}/eve/v1/web`]: { status: 503 } });
  app.onPick(() => [{ name: "order.csv", data: Buffer.from("1,2") }]);
  await attach(app);
  await app.waitFor("text:CSV");
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("id:unsent");
  // They stand in one place at a time.
  expect([app.value("id:composer"), app.count("id:upload"), app.count("id:own")]).toEqual(["", 0, 1]);
  await app.press("role:button[Edit Report]");
  await app.waitUntil(() => app.value("id:composer") === "Report");
  expect([app.count("id:upload"), app.count("id:own")]).toEqual([1, 0]);
});

test("sends files once the server has all of them, with words or alone", async () => {
  const server = hello();
  let full = true;
  const app = await openChat({
    ...server.network,
    [`POST ${ORG}/uploads*`]: ({ url }: Request) => full && url.includes("order.csv") ? { status: 507 } : { body: stored(url) },
  });
  const said = () => server.history.filter(({ role }) => role === "user").map(({ text, files }) => [text, ...files!.map(({ filename }) => filename)]);
  app.onPick(() => [{ name: "shelf.png", data: DOT }, { name: "order.csv", data: Buffer.from("1,2") }]);
  await app.type("id:composer", "Report");
  await attach(app);
  await app.waitFor("text:PNG");
  await app.waitFor("text:Your file space is full");
  expect(app.enabled("role:button[Send]")).toBe(false);
  full = false;
  await app.press("role:button[Upload order.csv again]");
  await app.waitFor("text:CSV");
  await send(app);
  await app.waitFor("text:ok");
  expect(app.count("id:upload")).toBe(0);
  await attach(app);
  await app.waitFor("text:CSV");
  await app.press("role:button[Remove shelf.png]");
  await send(app);
  await app.waitUntil(() => said().length === 2);
  expect(said()).toEqual([["Report", "shelf.png", "order.csv"], ["", "order.csv"]]);
});

test("says when Stop did not work, for as long as Setall goes on", async () => {
  // Setall goes on long enough for a slow phone to press Stop.
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { Report: ["Working ", "on ", "the ", "report."] });
  const app = await openChat({ ...server.network, [`DELETE ${SERVER}/eve/v1/web*`]: { status: 503 } });
  await app.type("id:composer", "Report");
  await send(app);
  await app.press("role:button[Stop]");
  await app.waitFor("text:Couldn't stop. Try again.");
  await app.waitFor("text:Working on the report.");
  await app.waitFor("role:alert", { state: "gone" });
});

test("shows the files of both sides, and reads pictures with the app's own session", async () => {
  const upload = (name: string) => ({ url: `/api/orgs/org/uploads/${"b".repeat(24)}/${name}`, filename: name });
  const report = `${ORG}/files/${"a".repeat(64)}/report.pdf`;
  const server = waka([
    { id: "sent", role: "user", text: "", files: [upload("shelf.png"), upload("order.xlsx")] },
    assistant("reply", `The [report](${report}) is ready. Its link is \`[code](${report.replace("report", "code")})\`.\n\n[report.pdf](${report})`),
  ]);
  const face = "/api/members/ann/photo?v=1";
  const sessions: Record<string, string | undefined> = {};
  const read = ({ url, headers }: { url: string; headers: Record<string, string> }) => {
    sessions[url] = Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization")?.[1];
    return { status: 404, body: "" };
  };
  const app = await openChat({
    ...server.network,
    [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { ...TEAM[`GET ${SERVER}/api/me/context?user&goals&activity`].body, user: { name: "Ann Lee", image: face } } },
    [`GET ${SERVER}${upload("shelf.png").url}`]: read,
    [`GET ${SERVER}${face}`]: read,
  });
  // A picture that cannot be shown is still a file to open.
  await app.waitFor("text:shelf.png");
  await app.press("text:order.xlsx");
  await app.press("text:report.pdf");
  expect(sessions).toEqual({ [SERVER + face]: "Bearer session.signature", [SERVER + upload("shelf.png").url]: "Bearer session.signature" });
  expect(app.openedUrls()).toEqual([SERVER + upload("order.xlsx").url, report]);
  expect(app.texts()).not.toContain("code.pdf");
  // The line that the server adds for a sent file would only repeat it.
  expect(app.texts().filter((text) => text === "report.pdf").length).toBe(1);
});

test("opens a linked doc in the app, and a site in the browser", async () => {
  const server = waka([assistant("reply", `Here are [Week 51](${SERVER}/p/week51?version=2) and [Store board](${SERVER}/p/board).`)]);
  const doc = (id: string, title: string, kind: string) => ({ body: { id, title, kind, version: { number: 2, createdAt: "2026-12-20T08:00:00Z" } } });
  const app = await openChat({
    ...server.network,
    [`GET ${SERVER}/api/docs/week51?version=2`]: doc("week51", "Week 51 sales", "doc"),
    [`GET ${SERVER}/api/docs/board`]: doc("board", "Store board", "site"),
  });
  await app.press("text:Store board >> nth=1");
  expect(app.openedUrls()).toEqual([`${SERVER}/p/board`]);
  await app.press("text:Week 51 >> nth=0");
  await app.waitFor("id:doc");
  await app.waitFor("text:Week 51 sales");
  await app.press("id:doc >> role:button[Back]");
  await app.waitFor("text:Here are Week 51 and Store board.");
  expect(app.openedUrls().length).toBe(1);
});

test("opens the sign-in of a card that still waits, and says how to get another once one ran out", async () => {
  const card = (service: string) => chatSignInMarkdown(`I need your ${service} account.`, service, `${SERVER}/connect/${service}`);
  const server = waka([
    assistant("note", card("Calendar")),
    { ...assistant("old", chatSignInSettledMarkdown(card("Notion"), { ending: "expired", service: "notion" })), issuedSignIn: true },
    { ...assistant("now", card("Linear")), issuedSignIn: true },
  ]);
  const app = await openChat(server.network);
  await app.waitFor("text:Not connected. Say “try again” and I'll send a new button.");
  expect(app.count("role:button[Connect Notion]")).toBe(0);
  expect(app.count("role:button[Connect Calendar]")).toBe(0);
  await app.press("role:button[Connect Linear]");
  expect(app.openedUrls()).toEqual([`${SERVER}/connect/Linear`]);
});

test("lets whoever may share a doc answer a teammate's request, which does not count as the start of a conversation", async () => {
  const request = { docId: "plan", memberId: "ben" };
  const server = waka([assistant("ask", `${docAccessMarker(request)}\n\nBen wants to see your document “Q3 plan”`)]);
  const answers: DocRequestReply["state"][] = ["live", "allowed"];
  const asked: unknown[] = [];
  const app = await openChat({
    ...server.network,
    [`GET ${SERVER}/eve/v1/doc-access/decision?doc=plan&member=ben`]: () =>
      ({ body: { state: answers.length ? "open" : "allowed", title: "Q3 plan", name: "Ben", email: "ben@shop.test" } satisfies DocRequest }),
    [`POST ${SERVER}/eve/v1/doc-access/decision`]: (press: Request) => {
      asked.push(bodyOf(press));
      return { body: { state: answers.shift()! } satisfies DocRequestReply };
    },
  });
  await app.waitFor("text:Ben wants to see your document “Q3 plan”");
  await app.waitFor("text:ben@shop.test");
  await app.waitUntil(() => server.sent.length > 0);
  expect(server.sent).toEqual([WEB_CHAT_INTRO]);
  await app.press("role:button[Open document]");
  expect(app.openedUrls()).toEqual([`${SERVER}/p/plan`]);
  // A doc with live data is not shared from here. The card says so and can be answered again.
  await app.press("role:button[Allow viewing]");
  await app.waitFor("role:alert");
  await app.press("role:button[Allow viewing]");
  await app.waitFor("id:decision");
  expect(app.texts().join("\n")).toContain("Ben can see “Q3 plan”.");
  expect(app.count("role:button[Allow viewing]") + app.count("role:alert")).toBe(0);
  expect(asked).toEqual([{ ...request, decision: "allow" }, { ...request, decision: "allow" }]);
});

test("sends another message while Setall still works", async () => {
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { Report: ["Working on ", "the report."], Shorter: ["The short report."] });
  const app = await openChat(server.network);
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("role:button[Stop]");
  await app.type("id:composer", "Shorter");
  await send(app);
  await app.waitFor("text:The short report.");
  await app.waitFor("role:button[Stop]", { state: "gone" });
  expect(server.sent).toEqual(["Report", "Shorter"]);
});

test("suggests the next message in full, and puts it into the composer with Tab or an arrow", async () => {
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { Invoices: ["A, B and C are open."] });
  const suggestion = "Which of them are overdue, and who should I write to first about the money?";
  const used: unknown[] = [];
  const app = await openChat({
    ...server.network,
    [`POST ${SERVER}/eve/v1/web/next-step*`]: { body: { suggestion } },
    [`PATCH ${SERVER}/eve/v1/web/next-step*`]: (request: Request) => { used.push(bodyOf(request)); return { status: 204 }; },
  });
  await app.type("id:composer", "Invoices");
  await send(app);
  await app.waitFor(`text:${suggestion}`);
  expect(app.layout(`text:${suggestion}`)).toMatchObject({ clipped: false });
  // A press on the words goes to the field under them.
  await app.type("id:composer", "");
  expect([app.value("id:composer"), app.count("id:next-step")]).toEqual(["", 1]);
  if (app.count("role:button[Use suggestion]")) await app.press("role:button[Use suggestion]");
  else await app.keyboard.press("tab");
  await app.waitFor("id:next-step", { state: "gone" });
  expect(app.value("id:composer")).toBe(suggestion);
  await app.type("id:composer", " Thanks");
  await send(app);
  await app.waitUntil(() => used.length > 2);
  expect(server.sent).toEqual(["Invoices", `${suggestion} Thanks`]);
  expect(used[2]).toEqual({ action: "sent", edited: true });
});

test("answers the request on the card by its ID and shows the decision there", async () => {
  const approve = clickMessage("stock", "Approve");
  const steps = Array.from({ length: 14 }, (_, index) => `Step ${index + 1}`);
  const server = waka([assistant("ask", approval("stock", undefined, steps.join("  \n")))], { [approve]: ["The stock check is scheduled."] });
  const app = await openChat(server.network);
  await app.waitFor("role:button[Approve]");
  const last = app.layout("text:Step 14")!;
  // A long request pushes the buttons down. Nothing that a person approves is hidden.
  expect(last.y + last.height).toBeLessThanOrEqual(app.layout("role:button[Approve]")!.y);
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
  const app = await openChat({ ...server.network, [`POST ${SERVER}/eve/v1/web`]: { status: 409 } });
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
  const app = await openChat(server.network);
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
  const app = await openChat(server.network);
  await app.waitFor("text:2 things need your OK");
  // The latest comes first. The other one is a press away.
  await app.waitFor("id:approval >> text:Comment in “Budget”");
  // The message whose card stands below says so, and no longer looks like one that waits for a press.
  const below = () => [0, 1].map((at) => app.accessibility(`id:request >> nth=${at}`)?.selected === true).join();
  await app.waitUntil(() => below() === "false,true");
  await app.press("text:Rename Plan?");
  await app.waitFor("id:approval >> text:Comment in “Plan”");
  await app.waitUntil(() => below() === "true,false");
  expect(app.texts().filter((text) => text === "Answer it below").length).toBe(1);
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
  const app = await openChat(server.network);
  await app.press("role:button[Stock]");
  await app.waitFor("text:Here is the stock report.");
  await app.waitFor("id:decision");
  expect(app.count("role:button[Sales]")).toBe(0);
  expect(server.metadata).toEqual([{ answer: { interactionId: "which", optionId: "stock" } }]);
});

test("answers a request in words instead of with its card", async () => {
  const server = waka([assistant("ask", approval("stock"))], { "每两小时一次": [approval("again", undefined, "Every 2 hours")] });
  const app = await openChat(server.network);
  await app.waitFor("role:button[Approve]");
  await app.type("id:composer", "每两小时一次");
  await send(app);
  await app.waitFor("text:Every 2 hours");
  await app.waitFor("role:button[Approve]");
  expect(server.sent).toEqual(["每两小时一次"]);
});

test("sends only the chosen items of a batch", async () => {
  const server = waka([assistant("ask", BATCH)]);
  const app = await openChat(server.network);
  await app.press("text:To: ben@shop.test");
  expect(app.texts()).toContain("Invoice 9\nHi Cem,\n\nYour <paid> copy — thank you.");
  await app.press("role:button[Send selected (2)]");
  await app.waitFor("text:ok");
  expect(server.metadata).toEqual([{
    answer: { interactionId: "1", optionId: "approve" }, batchInteraction: "ask.1", batchSelection: "1,3",
    batchPreview: JSON.stringify(["Send 3 emails?", EMAILS]),
  }]);
  // The card stays in the conversation, and says how many went out instead of offering the choice again.
  expect(app.texts()).toContain("Approved (2/3)");
  expect([app.count("role:image[Approved]"), app.count("role:image[Denied]"), app.count("role:checkbox")]).toEqual([2, 1, 0]);
  expect(app.texts().join("\n")).not.toContain("Send items 1, 3");
});

test("shows what a batch of files has in common once, and approves the terms as the server wrote them", async () => {
  const heading = "Write 2 files to acme/site?\nCreate · Branch: main · File contents hidden";
  const server = waka([assistant("ask", `<!--waka-batch:ask.2-->\n${heading}\n\n- about\\_us.html\n- index.html\n\n1. Approve\n2. Deny`)]);
  const app = await openChat(server.network);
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
const invitation = (key: string, text = "Send this invitation?\nTo: supplier@example.test") =>
  ({ key, platform: "telegram", text, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] }) satisfies WaitingRequests["items"][number];

/** The conversation, and what waits in the person's Telegram chat. `answer` is the server's reply to a press. */
async function openWithRequests(items: WaitingRequests["items"], answer: (key: string) => number) {
  const server = hello();
  const asked: unknown[] = [];
  const app = await openChat({
    ...server.network,
    [`GET ${REQUESTS}`]: () => ({ body: { items } }),
    [`POST ${REQUESTS}`]: (request: Request) => {
      const body = bodyOf(request);
      asked.push(body);
      return { status: answer(body.key as string), body: "" };
    },
  });
  await app.waitFor("text:From Telegram");
  // A card that has just appeared takes no press.
  await app.wait(800);
  return { app, server, asked };
}

test("answers a request from Telegram there, and keeps the card until the server drops it", async () => {
  const items = [invitation("first"), invitation("second", "Delete the old report?")];
  const { app, server, asked } = await openWithRequests(items, () => 202);
  await app.waitFor("text:supplier@example.test");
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
  const items = [invitation("first"), invitation("second", "Delete the old report?")];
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

test("offers no choice where only the other app can answer", async () => {
  const { app } = await openWithRequests([{ ...invitation("batch", "Send 2 emails?\n- Ann\n- Ben"), options: [] }], () => 409);
  await app.waitFor("text:Answer this in Telegram.");
  expect(app.count("role:button[Approve]")).toBe(0);
});

const task = (changes: Partial<JobTask> = {}): JobTask =>
  ({ id: "task", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5] }, channel: "web", room: null, ...changes });
const job = (id: string, title: string, changes: Partial<Job> = {}): Job => ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, conversation: true, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null, ...changes });
const jobs = (mine: Job[], team: Job[] = []) => ({ body: { mine, team } satisfies JobList });

test("goes on with a job in a conversation of its own, which also holds what its task sent to the member's own chat", async () => {
  const stock = job("stock", "Stock check", { state: "ready", task: task() });
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { Report: ["12 blankets are left."] }, { jobs: { stock: [assistant("first", "I look every evening.")] } });
  const read = server.network[`GET ${SERVER}/eve/v1/web*`];
  let opened = false;
  const app = await openHome({
    ...server.network,
    [`GET ${SERVER}/eve/v1/web*`]: (request: Request) => { opened ||= request.url.includes("conversation=stock"); return read(request); },
    [`GET ${ORG}/jobs`]: () => jobs([{ ...stock, state: opened ? "idle" : "ready" }]),
    [`GET ${ORG}/jobs/stock`]: { body: { ...stock, results: [{ id: "run", at: "2026-12-20T08:00:00Z", status: "success", text: "Nothing runs out today.", files: [] }] } satisfies JobDetail },
  });
  await rowSays(app, "stock", "Ready for you to check");
  await app.press("id:job-stock");
  await app.waitFor("text:I look every evening.");
  await app.waitFor("text:Nothing runs out today.");
  await app.type("id:composer", "Report");
  await send(app);
  await app.waitFor("text:12 blankets are left.");
  expect(server.jobs.stock!.map(({ text }) => text)).toEqual(["I look every evening.", "Report", "12 blankets are left."]);
  expect(server.history.length).toBe(1);
  // The home page knows at once that the member has read it.
  if (app.count("role:button[Back]")) await app.press("role:button[Back]");
  await rowSays(app, "stock", "Every weekday at 18:00", { timeout: 2000 });
});

test("says why a job brought no result, and sends one that was kept once more", async () => {
  const stock = job("stock", "Stock check", { state: "failed", task: task({ channel: "slack", room: "stores" }) });
  const run = { id: "run", at: "2026-12-20T08:00:00Z", status: "failed", text: "", files: [] };
  const outcomes: Resent["status"][] = [];
  const app = await openHome({
    ...hello().network,
    [`GET ${ORG}/jobs`]: () => jobs([{ ...stock, state: outcomes.includes("delivered") ? "idle" : "failed" }]),
    // What arrived in a chat app stays there.
    [`GET ${ORG}/jobs/stock`]: () => ({ body: { ...stock, results: outcomes.includes("delivered") ? []
      : [{ ...run, problem: { code: outcomes.length ? "slack_send_failed" : "slack_task_audience_unavailable", canResend: true } }] } satisfies JobDetail }),
    [`POST ${ORG}/reminders/task/runs/run/resend`]: () => {
      const status = outcomes.length ? "delivered" : "failed";
      outcomes.push(status);
      return { body: { ok: true, status } satisfies Resent };
    },
  });
  await app.press("id:job-stock");
  await app.waitFor("id:run >> text:Setall can't post in that Slack conversation. Check that it isn't archived and that Setall is still in it.");
  await app.waitFor("id:run >> text:Couldn't deliver the result");
  await app.press("role:button[Send again]");
  await app.waitFor("id:run >> text:The result didn't get to Slack.");
  // A computer says it in passing, and a phone where the button is.
  await app.waitFor(wide(app) ? "text:Not sent" : "id:run >> text:Not sent");
  expect(app.dialogs()).toEqual([]);
  await app.wait(4000);
  await app.press("role:button[Send again]");
  await app.waitFor("id:run", { state: "gone" });
  await app.waitFor("id:schedule >> text:Every weekday at 18:00, #stores");
  expect(outcomes).toEqual(["failed", "delivered"]);
});

test("makes a job of what the member asks for", async () => {
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { "Compare Prices": ["Fernhill is cheaper."] });
  const app = await openHome({
    ...server.network,
    [`GET ${ORG}/jobs`]: () => jobs([...Object.keys(server.jobs).map((id) => job(id, "Compare Prices", { reply: "Fernhill is cheaper." })), job("stock", "Stock check")]),
    [`GET ${ORG}/automation-templates`]: { body: { items: [{ id: "digest", title: "Channel digest", summary: "", suggestedCadence: "Weekdays", setupPrompt: "", recommendedTools: [] }] } satisfies TemplateList, delay: 3000 },
  });
  if (wide(app)) await giveJob(app, "Compare Prices");
  else {
    await app.press("role:button[New job]");
    await app.type("id:new-job", "Compare Prices");
    await app.waitFor("text:Channel digest");
    // The suggestions that came meanwhile leave the words alone.
    await app.press("role:button[Give Setall a job]");
  }
  await app.waitFor("id:bar >> text:Compare Prices");
  await app.waitFor("text:Fernhill is cheaper.");
  // The first message makes the job on the server, under an ID that nobody can guess.
  expect(Object.keys(server.jobs)[0]).toMatch(/^[a-z0-9]{24}$/);
  expect(server.metadata).toEqual([{ job: {} }]);
  expect(server.history.length).toBe(1);
  if (app.count("role:button[Back]")) await app.press("role:button[Back]");
  // The row says how Setall's last answer began, and that a job without one is done.
  await rowSays(app, Object.keys(server.jobs)[0]!, "Fernhill is cheaper.", { timeout: 2000 });
  await rowSays(app, "stock", "Done");
});

/** Goes back to the home page, which a wide window shows all the time. */
const goHome = async (app: App) => {
  if (app.count("role:button[Back]")) await app.press("role:button[Back]");
  await app.waitFor("id:ask");
};

test("makes no job before its first message, and keeps two of them apart", async () => {
  const server = waka([assistant("hello", "Hi, I'm Setall.")], { "Compare Prices": ["Fernhill is cheaper."], "Write to Mia": ["Mia has the email."] });
  const titles = ["Compare Prices", "Write to Mia"];
  const app = await openHome({ ...server.network, [`GET ${ORG}/jobs`]: () => jobs(Object.keys(server.jobs).map((id, index) => job(id, titles[index]!)).reverse()) });
  if (wide(app)) {
    await app.press("id:new-chat");
    await app.waitFor("id:job");
  } else {
    await app.press("role:button[New job]");
    await app.waitFor("id:new-job");
    expect(app.enabled("role:button[Give Setall a job]")).toBe(false);
    await app.press("role:button[Close]");
    await app.waitFor("id:new-job", { state: "gone" });
  }
  expect([server.sent, app.count("text:Compare Prices")]).toEqual([[], 0]);
  await giveJob(app, "Compare Prices");
  await app.waitFor("text:Fernhill is cheaper.");
  await goHome(app);
  await giveJob(app, "Write to Mia");
  await app.waitFor("text:Mia has the email.");
  expect(app.count("text:Fernhill is cheaper.")).toBe(0);
  // Nothing of them is said in the member's own chat.
  expect([server.metadata, server.history.length]).toEqual([[{ job: {} }, { job: {} }], 1]);
  const [first, second] = Object.keys(server.jobs);
  await goHome(app);
  await app.waitFor(`id:job-${second}`);
  // The latest comes first.
  expect(app.layout(`id:job-${second}`)!.y).toBeLessThan(app.layout(`id:job-${first}`)!.y);
  await app.press(`id:job-${first}`);
  await app.waitFor("text:Fernhill is cheaper.");
  expect(app.count("text:Mia has the email.")).toBe(0);
});

test("shows which job waits for the member's yes when they come back, and does nothing before that", async () => {
  const approve = clickMessage("mail", "Approve");
  const server = waka([assistant("hello", "Hi, I'm Setall.")], {
    "Remind Mia": ["I'll write to Mia.\n\n", approval("mail", "Send an email?", "To: mia@example.test")], [approve]: ["Mia has the email."],
  }, { delay: 4000 });
  let state: Job["state"] = "working";
  const stock = job("stock", "Stock check");
  const app = await openHome({
    ...server.network,
    [`GET ${ORG}/jobs`]: () => jobs([...Object.keys(server.jobs).map((id) => job(id, "Remind Mia", { state })), stock]),
  });
  await giveJob(app, "Remind Mia");
  await app.waitFor("text:I'll write to Mia.");
  // The member leaves while Setall works.
  const [id] = Object.keys(server.jobs);
  await goHome(app);
  if (app.count("id:job")) await app.press("id:ask");
  await app.waitFor("id:job", { state: "gone" });
  await rowSays(app, id!, "Working on it", { timeout: 25_000 });
  state = "asks";
  await rowSays(app, id!, "Needs your answer", { timeout: 25_000 });
  expect(app.count("text:Needs your answer")).toBe(wide(app) ? 0 : 1);
  expect(server.sent).toEqual(["Remind Mia"]);

  await app.press(`id:job-${id}`);
  await app.waitFor("text:mia@example.test");
  expect(server.sent).toEqual(["Remind Mia"]);
  await app.press("role:button[Approve]");
  await app.waitFor("text:Mia has the email.");
  state = "idle";
  expect(server.sent).toEqual(["Remind Mia", approve]);
  await goHome(app);
  await rowSays(app, id!, "Done", { timeout: 25_000 });
}, 90_000);

test("changes the days of a job, pauses it, and says when the server refuses", async () => {
  let stock = job("stock", "Stock check", { task: task() });
  const asked: unknown[] = [];
  const app = await openHome({
    ...hello().network,
    [`GET ${ORG}/jobs`]: () => jobs([stock]),
    [`GET ${ORG}/jobs/stock`]: () => ({ body: { ...stock, results: [] } satisfies JobDetail }),
    [`PATCH ${ORG}/reminders/task`]: (request: Request) => {
      const body = bodyOf(request);
      asked.push(body);
      if (asked.length > 2) return { status: 403, body: {} };
      stock = { ...stock, state: body.status ? "paused" : "idle", task: { ...stock.task!, ...body } };
      return { body: {} };
    },
  });
  await app.press("id:job-stock");
  await app.waitFor("id:schedule >> text:Every weekday at 18:00");
  await app.press("id:bar");
  await app.press("text:When it runs");
  await app.press(dayBox(app, "Saturday"));
  await saveTime(app, "18:00");
  await timeClosed(app);
  await app.waitFor("id:schedule >> text:Every Mon, Tue, Wed, Thu, Fri, Sat at 18:00");
  await optionsAgain(app);
  await app.press("text:Pause");
  await app.waitUntil(() => asked.length === 2);
  await app.waitFor("id:schedule >> text:Paused: Every Mon, Tue, Wed, Thu, Fri, Sat at 18:00");
  await optionsAgain(app);
  answer(app, "Close");
  await app.press("text:Turn on again");
  if (wide(app)) await app.waitFor("text:Couldn't save the change");
  else await app.waitUntil(() => app.dialogs().some(({ title }) => title === "Couldn't save the change"));
  await app.wait(4000);
  // What the page shows is what the server has.
  await optionsAgain(app);
  await app.waitFor("text:Turn on again");
  expect(asked).toEqual([{ schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5, 6] } }, { status: "paused" }, { status: "active" }]);
});

test("a member pauses a teammate's job after a question, because only others can turn it on again", async () => {
  // This member has no conversation of their own about the teammate's task.
  let stock = job("stock", "Stock check", { conversation: undefined, from: { name: "Ben Ode", image: null }, task: task({ visibility: "org", canManage: false }) });
  const asked: unknown[] = [];
  const app = await openHome({
    ...hello().network,
    [`GET ${ORG}/jobs`]: () => jobs([], [stock]),
    [`GET ${ORG}/jobs/stock`]: () => ({ body: { ...stock, results: [] } satisfies JobDetail }),
    [`PATCH ${ORG}/reminders/task`]: (request: Request) => {
      asked.push(bodyOf(request));
      stock = { ...stock, state: "paused", task: { ...stock.task!, status: "paused" } };
      return { body: {} };
    },
  });
  await app.press("id:job-stock");
  await app.press("id:bar");
  await app.waitFor("text:Everyone in Green Foods");
  expect(app.count("text:Delete")).toBe(0);
  await pressAndAnswer(app, "text:Pause", "Cancel");
  await app.wait(4000);
  expect(asked).toEqual([]);
  await optionsAgain(app);
  await pressAndAnswer(app, "text:Pause", "Pause");
  await app.waitUntil(() => asked.length === 1, { timeout: 10_000 });
  // Nothing is left that they could choose, so a computer has no menu any more.
  if (wide(app)) await app.waitFor("id:bar", { state: "gone" });
  else {
    await app.waitFor("id:schedule >> text:Paused: Every weekday at 18:00");
    await optionsAgain(app);
    await app.waitFor("text:Paused");
  }
  expect(asked).toEqual([{ status: "paused" }]);
  expect(app.count("text:Turn on again")).toBe(0);
}, 60_000);

test("deletes a job with its task after asking, and offers one that needs no tool on a phone's home page when none is left", async () => {
  let mine = [job("stock", "Stock check", { task: task() })];
  const server = hello();
  const app = await openHome({
    ...server.network,
    [`GET ${ORG}/jobs`]: () => jobs(mine),
    [`GET ${ORG}/jobs/stock`]: () => ({ body: { ...job("stock", "Stock check", { task: task() }), results: [] } satisfies JobDetail }),
    [`DELETE ${ORG}/jobs/stock`]: () => { mine = []; return { body: {} }; },
  });
  await app.press("id:job-stock");
  await app.press("id:bar");
  await pressAndAnswer(app, "text:Delete", "Delete");
  await app.waitFor("id:job", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:job-stock", { state: "gone" });
  // What is left is the member's own chat, or on a phone the home page.
  if (wide(app)) await app.waitFor("id:chat");
  await app.waitFor("text:Compare 2 competitors");
  // On a computer the conversation beside the list offers it too.
  await pressFor(app, "text:Compare 2 competitors >> nth=0", wide(app) ? "id:chat" : "id:job");
  // A computer begins with it in the member's own chat, and a phone in a conversation of its own.
  await app.waitFor("text:ok");
  if (wide(app)) return;
  await app.waitFor("id:bar >> text:Compare 2 competitors");
  expect(server.metadata).toEqual([{ job: { title: "Compare 2 competitors", quiet: true } }]);
});

test("deletes what an admin said about a teammate's job before the job itself", async () => {
  let team = [job("stock", "Stock check", { from: { name: "Ben Ode", image: null }, task: task({ visibility: "org" }) })];
  const server = waka([assistant("hello", "Hi, I'm Setall.")], {}, { jobs: { stock: [assistant("first", "12 blankets are left.")] } });
  const app = await openHome({
    ...server.network,
    [`GET ${ORG}/jobs`]: () => jobs([], team),
    [`GET ${ORG}/jobs/stock`]: () => ({ body: { ...team[0]!, results: [] } satisfies JobDetail }),
    [`DELETE ${ORG}/jobs/stock`]: () => {
      if (server.jobs.stock?.length) server.jobs.stock = [];
      else team = [];
      return { body: {} };
    },
  });
  for (const [said, option, about] of [[1, "Delete conversation", "The job itself stays."], [0, "Delete", "It stops running"]] as const) {
    await pressFor(app, "id:job-stock", "id:schedule");
    expect(app.count("text:12 blankets are left.")).toBe(said);
    await app.press("id:bar");
    if (wide(app)) {
      await app.press(`text:${option}`);
      await app.waitUntil(() => app.texts().some((text) => text.includes(about)));
      await app.press(`role:alertdialog >> role:button[${option}]`);
    } else await pressAndAnswer(app, `text:${option}`, option);
    await app.waitFor("id:job", { state: "gone", timeout: 10_000 });
    if (!wide(app)) expect(app.dialogs().at(-1)?.message).toContain(about);
  }
  await app.waitFor("id:job-stock", { state: "gone" });
}, 60_000);

const SLACK = `${ORG}/channels/slack`;
const connected = { body: slack({ connected: true, workspaceName: "Green Foods HQ" }) };
const channels = { body: { missingScope: false, channels: [
  { id: "C1", name: "general", isMember: true, isExternal: false, people: 7 },
  { id: "C2", name: "sales", isMember: false, isExternal: false, people: 3 },
  { id: "C3", name: "partner", isMember: false, isExternal: true, people: 4 },
] } };
/** The page with the invitations takes no press on the button that sends them before this many milliseconds. */
const SETTLED = 650;
/** How long that page ignores presses (`SETTLE_MS` in src/people.tsx). */
const IGNORED = 600;

const person = (index: number, state: SlackPerson["state"]) => ({ id: `U${index}`, name: `Person ${index}`, image: null, state }) satisfies SlackPerson;

const REPORT = "Next to 2 shops like yours\n\n# You're the cheapest\n\nOnce shipping is added\n\n- **Our blanket, $129** Free shipping\n- **Fernhill, $145** Free shipping";

/** A server that keeps the job of a first update and its task. `refuse` answers a request for that task with an error. */
function updates(reply: string, refuse?: (body: Record<string, unknown>) => string | null) {
  const server = waka([], { "*": [reply] });
  const asked: Record<string, unknown>[] = [];
  let made: JobTask | null = null;
  return {
    ...server, asked,
    network: {
      ...server.network,
      [`GET ${ORG}/jobs`]: () => jobs(Object.keys(server.jobs).map((id) => job(id, "Competitor prices", { task: made }))),
      [`POST ${ORG}/reminders`]: (request: Request) => {
        const body = bodyOf(request);
        asked.push(body);
        const error = refuse?.(body);
        if (error) return { status: 400, body: { error } };
        made = task({ schedule: body.schedule as JobTask["schedule"], channel: body.platform as JobTask["channel"] });
        return { status: 201, body: { reminder: { ...made, title: "Competitor prices" }, firstResultSent: "firstResult" in body } satisfies NewTask };
      },
      [`PATCH ${ORG}/reminders/task`]: (request: Request) => {
        const body = bodyOf(request);
        asked.push(body);
        made = { ...made!, ...body };
        return { body: {} };
      },
    },
  };
}

test("sends a new member's first report to their own Slack chat, and the next ones at the time they choose", async () => {
  const server = updates(REPORT);
  const app = await openHome({
    ...server.network,
    [`GET ${SLACK}`]: connected,
    [`GET ${SLACK}/people`]: { body: { people: [person(1, "new")], message: "Hi Person, I'm Setall." } satisfies SlackPeople },
  }, {});
  await app.press("text:Competitor prices");
  await app.waitFor("text:You're the cheapest");
  await app.waitFor("text:Our blanket, $129");
  await app.waitFor("text:Sent to you in Slack");
  const [id] = Object.keys(server.jobs);
  const { instruction, firstResult, ...rest } = server.asked[0]!;
  expect(rest).toEqual({ title: "Competitor prices", schedule: { kind: "weekly", time: "08:30", weekdays: [1] }, job: id, platform: "slack" });
  // What the member just saw, as a message. The next ones are the same work, asked for in that form.
  expect(firstResult).toBe("Hi Ann, here's your first update.\n\n**Next to 2 shops like yours You're the cheapest**\n\nOnce shipping is added\n\n- **Our blanket, $129** Free shipping\n- **Fernhill, $145** Free shipping\n\nEvery Monday at 08:30, only for you. To change that, reply here.");
  expect((instruction as string).split("\n")[0]).toBe(server.sent[0]!.split("\n")[0]);
  expect(instruction).not.toBe(server.sent[0]);

  await app.press("role:button[Change time]");
  await app.press(dayBox(app, "Tuesday"));
  await saveTime(app, "08:30");
  await app.waitFor("text:Every Mon, Tue at 08:30");
  await timeClosed(app);
  await app.press("role:button[Change time]");
  await app.press("role:button[Pause]");
  await app.waitFor("text:Paused");
  expect(server.asked.slice(1)).toEqual([{ schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2] }, status: "active" }, { status: "paused" }]);

  // The people of that Slack come next.
  await timeClosed(app);
  await app.press("role:button[Continue]");
  await app.waitFor("text:This is just the start");
  await app.press("role:button[Skip, invite later]");
  await app.waitFor("id:ask");
  // Setall introduces itself only after that, and never asks a second time.
  expect(app.storage()["welcomed:org"]).toBe("1");
});

test("keeps the reports in the app when Slack takes none", async () => {
  const server = updates(REPORT, ({ platform }) => platform === "slack" ? "slack_member_unavailable" : null);
  const app = await openHome({ ...server.network, [`GET ${SLACK}`]: connected }, {});
  await app.press("text:Competitor prices");
  await app.waitFor("text:Setall didn't find you in this Slack. Use the same email address in both.");
  await app.press("role:button[Get it in this app]");
  await app.waitFor("id:ask");
  await rowSays(app, Object.keys(server.jobs)[0]!, "Every Monday at 08:30");
  const [first, second] = server.asked;
  // The app draws a report itself, so it asks for the same one again.
  expect(second).toEqual({ ...first, platform: "web", instruction: server.sent[0], firstResult: undefined });
  expect(server.asked.length).toBe(2);
});

test("goes on in the job's conversation when Setall has a question instead of a report", async () => {
  const server = updates("What do you sell?");
  const app = await openHome({ ...server.network, [`GET ${SLACK}`]: connected }, {});
  await app.press("text:Competitor prices");
  await app.waitFor("id:job");
  await app.waitFor("text:What do you sell?");
  await app.waitFor("id:composer");
  // The app asked once, and its own words are not the member's. Nothing repeats what is no report.
  expect(server.metadata).toEqual([{ job: { title: "Competitor prices", quiet: true } }]);
  expect(server.asked).toEqual([]);
  expect(app.texts()).not.toContain(server.sent[0]);
});

test("has the job of the tool that a new member just connected first on the home page", async () => {
  const server = updates("Yesterday\n\n# $9,480\n\n12% more than last Wednesday");
  let accounts: ConnectorAccount[] = [];
  const ads = () => service("googleads", "Google Ads", { active: accounts.length });
  const older = job("team", "Weekly plan", { from: { name: "Ben Ode", image: null }, task: task({ visibility: "org" }) });
  const app = await openHome({
    ...server.network,
    [`GET ${ORG}/jobs`]: () => jobs(Object.keys(server.jobs).map((id) => job(id, "Ad spend", { service: "googleads", at: new Date().toISOString() })), [older]),
    [`GET ${ORG}/connectors`]: () => catalog([ads()]),
    [`GET ${ORG}/connectors/googleads/accounts`]: () => ({ body: { canManage: true, service: { displayName: "Google Ads", modes: ["oauth"], apiKeyLabel: null, apiKeyFields: [], customFields: [] }, accounts } }),
    [`POST ${ORG}/connectors/googleads/oauth?from=app`]: { body: { authorizationUrl: "https://connector.test/sign-in", connectionId: "conn" } },
  }, {});
  await app.press("text:Ad spend");
  await app.press("role:button[Continue to Google Ads]");
  await app.waitFor("text:Finish in your browser, then come back");
  expect(server.sent).toEqual([]);
  accounts = [{ id: "conn", label: "Ann's ads", accessScope: "personal", sharedBy: null, canManage: true, status: "active", addedBy: null, addedAt: "2026-12-24T09:00:00Z" }];
  // The report follows by itself once the server has the account.
  await app.waitFor("text:$9,480", { timeout: 10_000 });
  await app.waitFor("text:Finish in your browser, then come back", { state: "gone" });
  // The panel covers the page until it has faded.
  await app.wait(1000);
  expect(server.metadata).toEqual([{ job: { title: "Ad spend", service: "googleads", quiet: true } }]);
  await app.press("role:button[Get it in this app]");
  await app.waitFor("id:ask");
  const [id] = Object.keys(server.jobs);
  await app.waitFor(`id:job-${id} >> text:Ad spend`);
  expect(app.count("text:Compare 2 competitors")).toBe(0);
  expect(app.layout(`id:job-${id}`)!.y).toBeLessThan(app.layout("id:job-team")!.y);
}, 60_000);

test("offers a new member without tools or colleagues something to try, and what they skipped later on", async () => {
  const server = waka([], { "*": ["What do you sell?"] });
  let people = [person(0, "new"), person(1, "new")];
  const app = await openHome({
    ...server.network,
    [`GET ${ORG}/jobs`]: () => jobs(Object.keys(server.jobs).map((id) => job(id, "Compare 2 competitors", { state: "ready" }))),
    [`GET ${SLACK}`]: connected,
    [`GET ${SLACK}/people`]: () => ({ body: { people, message: "Hi Person, I'm Setall." } satisfies SlackPeople }),
    [`POST ${SLACK}/people`]: (request: Request) => { people = people.map((one) => ({ ...one, state: "invited" })); return { body: { sent: bodyOf(request).ids as string[], failed: [] } }; },
    [`GET ${ORG}/setup`]: { body: { tools: false, teammates: false, rewards: [] } satisfies SetupState },
  }, {});
  await app.press("role:button[Skip for now]");
  await app.waitFor("id:ask");
  // On a small phone the card, which loads by itself, moves the list below it out of sight. The member scrolls to it: a press
  // that has to scroll first can land on the card on Android.
  await app.waitFor("id:setup >> text:Invite your team");
  if (!wide(app)) {
    if (app.layout("text:Compare 2 competitors")!.clipped) await app.scroll("id:home", 300);
    await app.press("text:Compare 2 competitors");
    await app.waitFor("id:job");
    await app.waitFor("text:What do you sell?");
    expect(server.metadata.filter((one) => (one as { job?: object } | undefined)?.job)).toEqual([{ job: { title: "Compare 2 competitors", quiet: true } }]);
    await goHome(app);
    await app.waitFor(`id:job-${Object.keys(server.jobs)[0]}`);
  }

  // The invitations stay on the home page, also for those who close the card about them.
  await app.waitFor("id:setup >> text:Invite your team");
  await app.press("id:setup >> role:button[Close]");
  await app.waitFor("id:setup", { state: "gone" });
  await openInvitations(app);
  await app.waitFor("role:button[Invite all 2 people]");
  await app.wait(SETTLED);
  await app.press("role:button[Invite all 2 people]");
  // A wide window stays with the members, and a phone goes back to its home page.
  await app.waitUntil(() => app.texts().some((text) => text === (wide(app) ? "Invited in Slack" : "Sent to 2 people")));
}, 60_000);

test("keeps the way to the invitations on the home page for whoever skipped them after the first update", async () => {
  const server = updates(REPORT);
  const app = await openHome({
    ...server.network,
    [`GET ${SLACK}`]: connected,
    [`GET ${SLACK}/people`]: { body: { people: [person(1, "new")], message: "Hi Person, I'm Setall." } satisfies SlackPeople },
  }, {});
  await app.press("text:Competitor prices");
  await app.waitFor("text:Sent to you in Slack");
  await app.press("role:button[Continue]");
  await app.press("role:button[Skip, invite later]");
  await app.waitFor("id:ask");
  await app.waitFor(`id:job-${Object.keys(server.jobs)[0]} >> text:Competitor prices`);
  await openInvitations(app);
  await app.waitFor(wide(app) ? "id:invite-dialog >> role:button[Invite 1 person]" : "role:button[Invite 1 person]");
}, 60_000);

test("does not send the invitations with a second press meant for the page before them", async () => {
  const server = updates(REPORT);
  const asked: string[][] = [];
  const app = await openHome({
    ...server.network,
    [`GET ${SLACK}`]: connected,
    [`GET ${SLACK}/people`]: { body: { people: [person(0, "new"), person(1, "new")], message: "Hi Person, I'm Setall." } satisfies SlackPeople },
    [`POST ${SLACK}/people`]: (request: Request) => { const ids = bodyOf(request).ids as string[]; asked.push(ids); return { body: { sent: ids, failed: [] } }; },
  }, {});
  await app.press("text:Competitor prices");
  await app.waitFor("text:Sent to you in Slack");
  const before = app.layout("role:button[Continue]")!;
  const began = Date.now();
  await app.press("role:button[Continue]");
  await app.press("role:button[Invite all 2 people]");
  // In a simulator one press can take longer than the page takes none.
  if (Date.now() - began >= IGNORED) return;
  await app.wait(100);
  expect([asked.length, app.count("text:This is just the start")]).toEqual([0, 1]);
  // On a computer the pointer that pressed Continue is not over the button that writes to everyone.
  const after = app.layout("role:button[Invite all 2 people]")!;
  if (wide(app)) expect(after.y >= before.y + before.height || after.y + after.height <= before.y).toBe(true);
  await app.wait(SETTLED);
  await app.press("role:button[Invite all 2 people]");
  await app.waitUntil(() => asked.length > 0);
  expect(asked).toEqual([["U0", "U1"]]);
}, 60_000);

test("invites whom the admin chooses, and reminds once those who have not come", async () => {
  let people: SlackPerson[] = Array.from({ length: 7 }, (_, index) => person(index, "new"));
  const asked: string[][] = [];
  const groups = [{ id: "C1", name: "general", people: people.map(({ id }) => id) }, { id: "C2", name: "sales", people: ["U4", "U5", "UGUEST"] }];
  const read = (more = {}) => () => ({ body: { people, message: "Hi Person, I'm Setall.", ...more } satisfies SlackPeople });
  const app = await openHome({
    ...hello().network,
    [`GET ${SLACK}`]: connected,
    [`GET ${SLACK}/people`]: read(),
    [`GET ${SLACK}/people?groups`]: read({ groups }),
    [`POST ${SLACK}/people`]: (request: Request) => {
      const ids = bodyOf(request).ids as string[];
      asked.push(ids);
      const failed = asked.length === 1 ? ["U4"] : [];
      people = people.map((one) => !ids.includes(one.id) || failed.includes(one.id) ? one : { ...one, state: "invited", remindable: one.state === "new" });
      return { body: { sent: ids.filter((id) => !failed.includes(id)), failed } };
    },
  });
  // A computer has a dialog for this: see "invites from Slack with everyone chosen, by email, and with a link".
  if (wide(app)) return;
  await openInvitations(app);
  await app.press("role:button[See it]");
  await app.waitFor("text:Hi Person, I'm Setall.");
  await app.press("role:button[Close]");
  await app.waitFor("text:Hi Person, I'm Setall.", { state: "gone" });
  // Everyone is chosen at first, and nothing is sent yet.
  await app.waitFor("role:button[Invite all 7 people]");
  expect(asked).toEqual([]);
  await app.press("text:Everyone, 7 people");
  await app.waitFor("role:checkbox[#sales 2]");
  expect(app.count("role:checkbox[#general 7]")).toBe(0);
  await app.press("role:checkbox[All 7]");
  await app.press("role:checkbox[#sales 2]");
  await app.press("role:checkbox[Person 0]");
  await app.press("role:button[Done, 3 people]");
  await app.waitFor("role:button[Done, 3 people]", { state: "gone" });
  await app.press("role:button[Invite 3 people]");
  await app.waitFor("text:Couldn't reach 1 person. Try again.");
  // Those who got it are not chosen any more.
  await app.press("role:button[Invite 1 person]");
  await app.waitFor("text:Sent to 3 people");
  await app.press("id:team-pill");
  await app.press("role:button[Remind]");
  await app.waitFor("text:Reminded");
  expect(app.count("role:button[Remind]")).toBe(0);
  expect(asked.map((ids) => [...ids].sort())).toEqual([["U0", "U4", "U5"], ["U4"], ["U0", "U4", "U5"]]);
});

/** Leaves the settings of a wide window for the member's own chat. */
const backToChat = async (app: App) => {
  await app.press("role:button[Back to Setall]");
  await app.waitFor("id:ask");
};

test("says what the team still has to do and what a teammate brings it, until all of that is done", async () => {
  let tools = false, joined = false;
  let people = [person(0, "new"), person(1, "new")];
  const app = await openHome({
    ...hello().network,
    [`GET ${SLACK}`]: connected,
    [`GET ${SLACK}/people`]: () => ({ body: { people, message: "Hi Person, I'm Setall." } satisfies SlackPeople }),
    [`POST ${SLACK}/people`]: (request: Request) => {
      const ids = bodyOf(request).ids as string[];
      people = people.map((one) => ({ ...one, state: "invited" }));
      return { body: { sent: ids, failed: [] } };
    },
    [`GET ${ORG}/setup`]: () => ({ body: { tools, teammates: joined, rewards: [
      { stage: "signup", credits: 1000, unlockedAt: "2026-12-20T08:00:00Z" },
      { stage: "slack", credits: 4000, unlockedAt: null },
      { stage: "team", credits: 2500, unlockedAt: joined ? "2026-12-20T08:00:00Z" : null },
    ] } satisfies SetupState }),
  });
  // In a wide window Setall itself says it at the end of the chat, and the credits stand beside the step that brings them.
  const [first, bonus, added] = wide(app)
    ? ["I can't help your team yet. I need tools to work with and people to help.", "+2,500 credits", "2,500 credits added"]
    : ["Setall can't help your team yet", "When the first teammate joins, your team gets 2,500 free credits.", "2,500 free credits added."];
  await app.waitFor(`id:setup >> text:${first}`);
  await app.waitFor(`id:setup >> text:${bonus}`);
  // The invitations are in one place.
  expect(app.count("text:Invite your team")).toBe(1);

  tools = true;
  await app.press(wide(app) ? "id:setup >> role:button[Connect a tool]" : "text:Connect a tool");
  await app.waitFor("id:tools");
  if (app.count("role:button[Back]")) await app.press("role:button[Back]");
  else await app.press("id:ask");
  await app.waitFor("id:setup >> text:2 people don't have Setall yet");
  await app.press(wide(app) ? "id:setup >> role:button[Invite your team]" : "text:Invite your team");
  await app.waitFor("role:button[Invite all 2 people]");
  await app.wait(SETTLED);
  await app.press("role:button[Invite all 2 people]");
  // A wide window stays with the members.
  if (wide(app)) {
    await app.waitFor("text:Invited in Slack");
    await backToChat(app);
  }
  await app.waitFor("id:setup >> text:Setall is ready for your whole team");
  if (!wide(app)) await app.waitFor(`id:setup >> text:${bonus}`);

  joined = true;
  await app.press("id:team-pill");
  if (wide(app)) await app.press("role:menuitem[Members and invitations]");
  await app.waitFor("id:team");
  if (app.count("role:button[Home]")) await app.press("role:button[Home]");
  else await backToChat(app);
  await app.waitFor(`id:setup >> text:${added}`);
  expect(app.count(`text:${bonus}`)).toBe(0);
});

test("moves to another team and starts over with its jobs", async () => {
  let team = "org";
  const app = await openHome({
    ...hello().network,
    [`GET ${SERVER}/api/me/context?user&goals&activity`]: () => ({ body: { orgId: team, organizations: [{ id: "org", name: "Green Foods", role: "admin" }, { id: "other", name: "Blue Drinks", role: "member" }] } satisfies MemberContext }),
    [`GET ${ORG}/jobs`]: jobs([job("stock", "Stock check")]),
    [`GET ${SERVER}/api/orgs/other/jobs`]: jobs([job("bottles", "Count the bottles")]),
    [`POST ${SERVER}/api/auth/organization/set-active`]: (request: Request) => { team = bodyOf(request).organizationId as string; return { body: {} }; },
  }, { "welcomed:org": "1", "welcomed:other": "1" });
  await app.waitFor("text:Stock check");
  await app.press("id:team-pill");
  await app.press("role:menuitemradio[Blue Drinks]");
  await app.waitFor("text:Count the bottles");
  await app.waitFor("id:team-pill >> text:Blue Drinks");
  expect(app.texts()).not.toContain("Stock check");
});

const TELEGRAM = `${ORG}/channels/telegram`;
const CODE = "a".repeat(32);
const QR = "data:image/png;base64,iVBORw0KGgo=";

test("connects Telegram once the server says so, and disconnects it after asking", async () => {
  let linked = false;
  let pendingUntil: string | null = null;
  const app = await openChatApps({
    [`GET ${TELEGRAM}`]: () => ({ body: { available: true, linked, openUrl: linked ? "https://t.me/SetallBot" : null, pendingUntil } }),
    [`POST ${TELEGRAM}?from=app`]: () => {
      pendingUntil = new Date(Date.now() + 600_000).toISOString();
      return { body: { link: `https://t.me/SetallBot?start=${CODE}`, qrImage: QR, expiresAt: pendingUntil } };
    },
    [`DELETE ${TELEGRAM}`]: () => { linked = false; return { body: { linked: false, openUrl: null } }; },
  });
  await app.press("role:button[Connect Telegram]");
  await app.waitFor("role:button[Open Telegram]");
  expect(app.count("id:telegram >> text:Connected")).toBe(0);
  linked = true;
  await app.waitFor("id:telegram >> text:Connected", { timeout: 6000 });
  expect(app.count("role:button[Connect Slack]")).toBe(0);
  await pressAndAnswer(app, "role:button[Disconnect Telegram]", "Cancel");
  // The button takes no press until the question has left the screen.
  await app.waitUntil(() => app.enabled("role:button[Disconnect Telegram]"));
  expect(linked).toBe(true);
  await pressAndAnswer(app, "role:button[Disconnect Telegram]", "Disconnect");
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
      return { body: { link: `https://t.me/SetallBot?start=${CODE}`, qrImage: QR, expiresAt } };
    },
  });
  await app.press("role:button[Connect Telegram]");
  await app.waitFor("text:That link expired. Connect again.", { timeout: 6000 });
  await app.waitFor("role:button[Connect Telegram]");
});

test("an admin installs Slack in the browser and then adds channels", async () => {
  let done = false;
  const joined: unknown[] = [];
  const app = await openChatApps({
    [`GET ${SLACK}`]: () => done ? connected : { body: slack() },
    [`GET ${SLACK}/join`]: channels,
    [`POST ${SLACK}/join`]: (request: Request) => {
      joined.push(bodyOf(request));
      return { body: { joined: ["C2"], alreadyIn: [], failed: [], missingScope: false } };
    },
  });
  await app.press("role:button[Connect Slack]");
  await app.waitFor("text:Finish in your browser, then come back");
  done = true;
  await app.waitFor("text:#sales", { timeout: 6000 });
  expect(app.texts()).not.toContain("#partner");
  await app.press("role:checkbox[#sales]");
  await app.press("role:button[Add to 1 channel]");
  await app.waitFor("id:slack >> text:Green Foods HQ");
  expect(app.count("id:slack >> text:Connected")).toBe(1);
  expect(joined).toEqual([{ channelIds: ["C2"] }]);
});

test("a member sees who can connect Slack", async () => {
  const app = await openChatApps({
    [`GET ${TELEGRAM}`]: { status: 503, body: { error: "telegram_setup_failed" } },
    [`GET ${SLACK}`]: { body: slack({ canManage: false, installUrl: null }) },
  });
  await app.waitFor("text:Ask Ann Lee to connect it");
  expect(app.count("role:button[Connect Slack]")).toBe(0);
  await app.waitFor("text:Couldn't load this");
  // What the server has not set up is named without a way to connect it. Telegram, which could not be read, is not one of them.
  expect(app.count("id:not-set-up >> text:WhatsApp")).toBe(1);
  expect(app.count("id:not-set-up >> text:Telegram")).toBe(0);
  expect(app.count("role:button[Connect WhatsApp]")).toBe(0);
});

test("links iMessage and WhatsApp with their own codes", async () => {
  const IMESSAGE = `${ORG}/channels/imessage`;
  const WHATSAPP = `${ORG}/channels/whatsapp`;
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
  await app.waitFor("id:imessage >> text:ann@example.test", { timeout: 6000 });
  // A link to anywhere but WhatsApp is not one the server builds.
  await app.press("role:button[Connect WhatsApp]");
  await app.waitFor("text:Couldn't connect WhatsApp. Try again.");
});

test("an admin sees that Teams still needs the app after signing in to Microsoft", async () => {
  let step = 0;
  const app = await openChatApps({
    [`GET ${ORG}/channels/teams`]: () => ({ body: { configured: true, connected: step > 0, installed: step > 1, canManage: true, chatUrl: "https://teams.microsoft.com/l/chat/0/0?users=28:app" } satisfies TeamsStatus }),
  });
  await app.press("role:button[Connect Microsoft Teams]");
  await app.waitFor("text:Finish in your browser, then come back");
  step = 1;
  await app.waitFor("role:button[Continue setup Microsoft Teams]", { timeout: 6000 });
  step = 2;
  await app.waitFor("role:button[Open chat Microsoft Teams]", { timeout: 6000 });
  expect(app.count("id:teams >> text:Connected")).toBe(1);
});

const CONNECTORS = `${ORG}/connectors`;
const connector = (displayName: string, modes: string[], fields = {}) => ({ displayName, modes, apiKeyLabel: null, apiKeyFields: [], customFields: [], ...fields });
const account = (changes = {}) => ({ id: "conn", label: "Ann's Gmail", accessScope: "personal", sharedBy: null, canManage: true, status: "active", addedBy: { id: "ann", name: "Ann Lee" }, addedAt: "2026-12-24T09:00:00Z", ...changes }) satisfies ConnectorAccount;

test("finds a service, signs in to it in the browser and waits for the account the server confirms", async () => {
  let accounts: ConnectorAccount[] = [];
  const started: unknown[] = [], renamed: unknown[] = [];
  const app = await openTools({
    [`PATCH ${CONNECTORS}/gmail/accounts/conn`]: (request: Request) => { renamed.push(bodyOf(request)); return { body: {} }; },
    [`GET ${CONNECTORS}`]: () => catalog([service("shopify", "Shopify"), service("gmail", "Gmail", { active: accounts.length > 1 ? 1 : 0 }, ["email"])]),
    [`GET ${CONNECTORS}/gmail/accounts`]: () => ({ body: { canManage: true, service: connector("Gmail", ["oauth"]), accounts } }),
    [`POST ${CONNECTORS}/gmail/oauth?from=app`]: (request: Request) => {
      started.push(bodyOf(request));
      return { body: { authorizationUrl: "https://connector.test/sign-in", connectionId: "conn" } };
    },
  });
  // A computer has a page for a service and a dialog for the rest: see the tests of the tools in a wide window.
  if (wide(app)) return;
  await app.waitFor("text:Shopify");
  await app.type("id:tool-search", "EMAIL");
  await app.waitFor("text:Shopify", { state: "gone" });
  await app.press("id:service-gmail");
  // A new account is the member's own until they share it, and its name says whose it is.
  await app.waitUntil(() => app.value("label:Account name") === "Ann Lee's Gmail");
  await app.press("text:Everyone in Green Foods can ask about it");
  await app.waitUntil(() => app.value("label:Account name") === "Team Gmail");
  await app.press("role:button[Continue to Gmail]");
  await app.waitFor("text:Finish in your browser, then come back");
  expect(started).toEqual([{ scope: "team", label: "Team Gmail" }]);
  accounts = [account({ id: "other", label: "Another account" })];
  await app.wait(3000);
  // Another account of the service is not the one this sign-in is for.
  expect(app.texts()).toContain("Finish in your browser, then come back");
  accounts = [account({ accessScope: "team" }), ...accounts];
  await app.waitFor("text:Finish in your browser, then come back", { state: "gone", timeout: 6000 });
  await app.waitFor("id:service-gmail >> text:Connected");
  // The server names the account of a sign-in after the member, so the app gives it the name of the form.
  expect(renamed).toEqual([{ label: "Team Gmail" }]);
});

test("connects with a key only once every required field is filled, and keeps it when the service refuses", async () => {
  const saved: unknown[] = [];
  const app = await openTools({
    [`GET ${CONNECTORS}`]: () => catalog([service("shop", "Shop", { active: saved.length > 1 ? 1 : 0 })], false),
    [`GET ${CONNECTORS}/shop/accounts`]: { body: {
      canManage: false, accounts: [],
      service: connector("Shop", ["api_key"], { apiKeyLabel: "Shop key", apiKeyFields: [{ key: "domain", label: "Domain", required: true, secret: false }, { key: "note", label: "Note", required: false, secret: false }] }),
    } },
    [`POST ${CONNECTORS}/shop/api-key?from=app`]: (request: Request) => {
      saved.push(bodyOf(request));
      return saved.length === 1 ? { status: 400, body: { error: "credential_rejected" } } : { body: { status: "active", connectionId: "conn" } };
    },
  });
  // A computer has a page for a service and a dialog for the rest: see the tests of the tools in a wide window.
  if (wide(app)) return;
  await app.press("id:service-shop");
  await app.type("label:Shop key", "secret");
  await expect(app.press("role:button[Connect]")).rejects.toThrow("disabled");
  // Any member may add an account for the whole team.
  await app.press("text:Everyone in Green Foods can ask about it");
  await app.type("label:Domain", "shop.test");
  await app.press("role:button[Connect]");
  await app.waitFor("text:The service didn't accept this. Check it and try again.");
  await app.press("role:button[Connect]");
  await app.waitFor("role:button[Shop]");
  const sent = { apiKey: "secret", extra: { domain: "shop.test" }, scope: "team", label: "Team Shop" };
  expect(saved).toEqual([sent, sent]);
});

test("reconnects an expired account and says when the sign-in did not finish", async () => {
  let status = "expired";
  const started: unknown[] = [];
  const app = await openTools({
    [`GET ${CONNECTORS}`]: catalog([service("gmail", "Gmail", { expired: 1 })]),
    [`GET ${CONNECTORS}/gmail/accounts`]: () => ({ body: { canManage: true, service: connector("Gmail", ["oauth"]), accounts: [account({ status })] } }),
    [`POST ${CONNECTORS}/gmail/oauth?from=app`]: (request: Request) => {
      started.push(bodyOf(request));
      status = "reconnecting";
      return { body: { authorizationUrl: "https://connector.test/sign-in", connectionId: "conn" } };
    },
  });
  // A computer has a page for a service and a dialog for the rest: see the tests of the tools in a wide window.
  if (wide(app)) return;
  await app.press("role:button[Gmail]");
  await app.press("role:button[Reconnect Ann's Gmail]");
  await app.waitFor("text:Finish in your browser, then come back");
  expect(started).toEqual([{ connectionId: "conn" }]);
  status = "expired";
  await app.waitFor("text:That didn't work. Try again.", { timeout: 6000 });
  await app.waitFor("role:button[Reconnect Ann's Gmail]");
});

test("adds an MCP server for the team, and removes it after asking", async () => {
  let servers: McpServerList["servers"] = [];
  const asked: unknown[] = [];
  const app = await openTools({
    [`GET ${ORG}/mcp-servers`]: () => ({ body: { canManage: true, servers } satisfies McpServerList }),
    [`POST ${ORG}/mcp-servers`]: (request: Request) => {
      asked.push(bodyOf(request));
      if (asked.length === 1) return { status: 400, body: {} };
      servers = [{ id: "erp", name: "Stock", url: "https://mcp.shop.test/sse", enabled: true, auth: { type: "none" } }];
      return { status: 201, body: {} };
    },
    [`DELETE ${ORG}/mcp-servers/erp`]: () => { servers = []; return { body: {} }; },
  });
  // A computer has a page for a service and a dialog for the rest: see the tests of the tools in a wide window.
  if (wide(app)) return;
  await app.press("role:button[Tools]");
  await app.press("role:menuitemradio[MCP servers]");
  await app.press("text:Add an MCP server");
  await app.type("label:Name", "Stock");
  await app.type("label:Server address", "mcp.shop.test/sse");
  await app.press("role:button[Connect]");
  await app.waitFor("text:Couldn't add it. Check the address and try again.");
  await app.press("role:button[Connect]");
  await app.waitFor("text:mcp.shop.test");
  const server = { name: "Stock", url: "https://mcp.shop.test/sse" };
  expect(asked).toEqual([server, server]);
  await app.waitFor("label:Server address", { state: "gone" });
  await pressAndAnswer(app, "role:button[Remove Stock]", "Remove");
  await app.waitFor("text:mcp.shop.test", { state: "gone", timeout: 10_000 });
});

/** Whether the window got the size that a test asked for. The screen of a phone or its simulator keeps its own, so a test of a wide window ends there. */
const sized = (asked: Promise<unknown>) => asked.then(() => true, (error: Error) => { if (!/device/.test(error.message)) throw error; return false; });

/** Opens the tools in a wide window, where they fill the page beside the sidebar. */
async function openIntegrations(network: object) {
  const app = await openHome({ ...hello().network, ...network });
  if (!await sized(app.setViewport(1280, 800))) return null;
  await app.press("id:nav-tools");
  await app.waitFor("id:tools");
  return app;
}
/** Shows the tools of one category, or of all: from the list beside them, or from the menu that stands for it on a small screen, such as that of a Windows runner. */
async function narrow(app: App, category?: string) {
  if (app.count("id:categories")) return app.press(`id:categories >> text:${category ?? "All"}`);
  await app.press("label:Categories");
  await app.press(`role:option[${category ?? "All categories"}]`);
}
const TOOLS = [
  service("shopify", "Shopify", {}, [], ["cross_border_ecommerce"]), service("hubspot", "HubSpot", {}, [], ["marketing"]),
  service("gmail", "Gmail", { active: 1 }, ["email"], ["communication"]),
];
const KINDS = [{ id: "cross_border_ecommerce", displayName: "x", count: 1 }, { id: "marketing", displayName: "x", count: 1 }, { id: "new_kind", displayName: "New kind", count: 1 }];
const ADDED = {
  [`GET ${ORG}/browser-sign-ins`]: { body: { offered: true, available: true, signIns: [] } satisfies SignedInSites },
  [`GET ${ORG}/custom-apis`]: { body: { canManage: true, apis: [{ id: "erp", name: "Stock system", baseUrl: "https://stock.green.test/v1" }] } satisfies CustomApiList },
  [`GET ${ORG}/mcp-servers`]: { body: { canManage: true, servers: [] } satisfies McpServerList },
};
const tops = (app: App, ids: string[]) => ids.map((id) => app.layout(`id:${id}`)!).map(({ x, y }) => y * 10_000 + x);

test("shows what the member has first among all tools in a wide window, and narrows them by kind, by category and by name", async () => {
  const app = await openIntegrations({ ...ADDED, [`GET ${CONNECTORS}`]: catalog(TOOLS, true, KINDS) });
  if (!app) return;
  await app.waitFor("id:apis-erp >> text:1 Team");
  await app.waitFor("id:service-gmail >> text:1 Private");
  const order = tops(app, ["apis-erp", "service-gmail", "service-shopify", "service-hubspot"]);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  // Beside the cards, the keyboard reaches the categories first, because the cards can be many.
  if (app.count("id:categories")) expect(app.texts().indexOf("New kind")).toBeLessThan(app.texts().indexOf("Stock system"));
  // A category without a name in the app keeps the server's.
  await narrow(app, "New kind");
  await app.waitFor("id:service-gmail", { state: "gone" });
  await narrow(app, "Marketing");
  await app.waitFor("id:service-hubspot");
  await app.waitFor("id:service-shopify", { state: "gone" });
  expect(app.count("id:service-hubspot")).toBe(1);
  expect(app.count("id:apis-erp")).toBe(0);
  await app.press("role:radio[Connected 1]");
  await narrow(app);
  await app.waitFor("id:service-gmail");
  expect(app.count("id:service-hubspot")).toBe(0);
  await app.press("role:radio[Custom 1]");
  await app.waitFor("id:apis-erp");
  expect(app.count("id:service-gmail")).toBe(0);
  await app.press("role:radio[All]");
  await app.type("id:tool-search", "zzz");
  await app.waitFor("text:No match for “zzz”");
  await app.press("role:button[Connect it another way]");
  await app.waitFor("id:not-listed >> text:Use its website");
});

test("connects an account from a service's own page, with a name and a choice of who may use it, and stays there", async () => {
  let accounts: ConnectorAccount[] = [account({ id: "team", label: "Team Gmail", accessScope: "team", addedAt: new Date().toISOString() })];
  const started: unknown[] = [], renamed: unknown[] = [];
  const app = await openIntegrations({
    ...ADDED,
    [`GET ${CONNECTORS}`]: catalog(TOOLS, true, KINDS),
    [`GET ${CONNECTORS}/gmail/accounts`]: () => ({ body: { canManage: true, service: connector("Gmail", ["oauth"]), accounts } }),
    [`POST ${CONNECTORS}/gmail/oauth?from=app`]: (request: Request) => {
      started.push(bodyOf(request));
      // A teammate's private account, which the member cannot see, has the name.
      if (bodyOf(request).label === "Shop inbox") return { status: 409, body: { error: "label_taken" } };
      return { body: { authorizationUrl: "https://connector.test/sign-in", connectionId: "mine" } };
    },
    [`PATCH ${CONNECTORS}/gmail/accounts/mine`]: (request: Request) => {
      renamed.push(bodyOf(request));
      accounts = accounts.map((item) => item.id === "mine" ? { ...item, label: String(bodyOf(request).label) } : item);
      return { body: {} };
    },
  });
  if (!app) return;
  await app.press("id:service-gmail");
  await app.waitFor("id:service >> text:Ann Lee added it today");
  await app.press("role:button[Add account]");
  expect(app.value("label:Account name")).toBe("Ann Lee's Gmail");
  // It is only the member's own unless they say otherwise, and whoever shares a mailbox reads first what the team then sees.
  const scopes = () => (["Private", "Team"] as const).map((name) => app.accessibility(`role:radio[${name}]`)?.checked);
  expect(scopes()).toEqual(["true", "false"]);
  expect(app.layout("role:radio[Private]")!.y).toBeLessThan(app.layout("role:radio[Team]")!.y);
  const seen = "text:Through Setall, teammates can see everything in this account, including emails with sign-in codes and password resets.";
  expect(app.count(seen)).toBe(0);
  await app.press("role:radio[Team]");
  await app.waitFor(seen);
  // The team's first account has the name of a second one already.
  await app.waitUntil(() => app.value("label:Account name") === "Team Gmail 2");
  await app.press("role:button[Cancel]");
  await app.waitFor("id:connect", { state: "gone" });
  await app.press("role:button[Add account]");
  await app.waitFor("id:connect");
  expect(scopes()).toEqual(["true", "false"]);
  await app.clear("label:Account name");
  await app.type("label:Account name", "Shop inbox");
  await app.press("role:button[Continue]");
  await app.waitFor("text:Your team already has an account with this name. Try a different one.");
  await app.clear("label:Account name");
  await app.type("label:Account name", "Ann's inbox");
  await app.press("role:button[Continue]");
  await app.waitFor("text:Finish in your browser, then come back");
  expect(started).toEqual([{ scope: "personal", label: "Shop inbox" }, { scope: "personal", label: "Ann's inbox" }]);
  // The server names the account of a sign-in itself.
  accounts = [...accounts, account({ id: "mine", label: "Ann Lee's Gmail" })];
  await app.waitFor("id:connect", { state: "gone", timeout: 6000 });
  await app.waitFor("id:service >> text:Ann's inbox");
  expect(renamed).toEqual([{ label: "Ann's inbox" }]);
  await app.waitFor("id:service >> text:Private");
  await app.press("id:service >> role:button[Integrations]");
  await app.waitFor("id:tools");
});

test("lists an account that a colleague shares with their department among the shared ones", async () => {
  const app = await openIntegrations({
    [`GET ${CONNECTORS}`]: catalog([service("books", "Books", { active: 1, personal: none, department: { ...none, active: 1 } })]),
    [`GET ${CONNECTORS}/books/accounts`]: { body: { canManage: false, service: connector("Books", ["oauth"]),
      accounts: [account({ label: "Ledger", accessScope: "department", canManage: false, sharedBy: { name: "Bob Ray" } })] } },
  });
  if (!app) return;
  await app.waitFor("id:service-books >> text:1 Shared");
  await app.press("id:service-books");
  await app.waitFor("id:service >> text:Shared");
  await app.waitFor("id:service >> text:Shared by Bob Ray");
});

test("has a message for the colleague who runs a tool, and remembers that the member asked", async () => {
  const app = await openIntegrations({
    ...ADDED,
    [`GET ${CONNECTORS}`]: catalog(TOOLS, true, KINDS),
    [`GET ${CONNECTORS}/hubspot/accounts`]: { body: { canManage: true, service: connector("HubSpot", ["oauth"]), accounts: [] } },
    [`GET ${SERVER}/api/auth/get-session`]: { body: { user: { id: "Ann Lee", timeZone: "UTC", locale: "en" } } },
  });
  if (!app) return;
  await app.press("id:service-hubspot");
  await app.waitFor("text:No accounts yet.");
  expect(app.count("role:button[Connect HubSpot]")).toBe(1);
  await app.press("role:button[Someone else runs it? Ask them]");
  await app.waitFor("id:ask-colleague >> text:Ben");
  // Nobody asks themselves.
  expect(app.count("id:ask-colleague >> text:Ann Lee")).toBe(0);
  await app.type("id:colleague-search", "ce");
  await app.waitFor("id:ask-colleague >> text:Ben", { state: "gone" });
  await app.press("id:ask-colleague >> text:Cem");
  const words = "Hi Cem, could you connect HubSpot to Setall and share it with the team? Then Setall can work with it for all of us.";
  await app.waitFor(`text:${words}`);
  await app.press("role:button[Copy message]");
  await app.waitFor("role:button[Copied]");
  expect(app.clipboard()).toBe(`${words}\n${SERVER}/connector/hubspot?org=org`);
  await app.press("role:button[Close]");
  await app.waitFor("id:ask-colleague", { state: "gone" });
  await app.press("id:service >> role:button[Integrations]");
  await app.waitFor("id:service-hubspot >> text:Asked");
});

test("adds a tool that is not in the list with its key, or asks Setall to sign in to its website", async () => {
  const saved: unknown[] = [];
  let apis: CustomApiList["apis"] = [];
  const app = await openIntegrations({
    ...ADDED,
    [`GET ${CONNECTORS}`]: catalog(TOOLS, true, KINDS),
    [`GET ${ORG}/custom-apis`]: () => ({ body: { canManage: true, apis } satisfies CustomApiList }),
    [`POST ${ORG}/custom-apis`]: (request: Request) => {
      saved.push(bodyOf(request));
      if (saved.length === 1) return { status: 409, body: { error: "name_taken" } };
      apis = [{ id: "erp", name: "Stock", baseUrl: "https://stock.green.test/v1" }];
      return { status: 201, body: {} };
    },
    // An admin has not let Setall use websites.
    [`GET ${ORG}/browser-sign-ins`]: { body: { offered: true, available: false, signIns: [] } satisfies SignedInSites },
  });
  if (!app) return;
  await app.press("role:button[Add custom]");
  await app.waitFor("text:A team admin can let Setall use websites in the web console");
  await app.press("text:Use an API key");
  await app.type("label:Tool name", "Stock");
  await app.type("label:API address", "stock.green.test/v1");
  await expect(app.press("id:not-listed >> role:button[Connect]")).rejects.toThrow("disabled");
  await app.type("label:API key", "secret");
  await app.press("id:not-listed >> role:button[Connect]");
  await app.waitFor("text:This name is taken. Try a different one.");
  await app.press("id:not-listed >> role:button[Connect]");
  await app.waitFor("id:apis-erp >> text:stock.green.test");
  const api = { name: "Stock", baseUrl: "https://stock.green.test/v1", authType: "bearer", allowedMethods: ["GET"], credentials: { secret: "secret" } };
  expect(saved).toEqual([api, api]);
});

test("asks a colleague from the sheet of a service on a phone, and says so in the list", async () => {
  const app = await openTools({
    [`GET ${CONNECTORS}`]: catalog(TOOLS),
    [`GET ${CONNECTORS}/hubspot/accounts`]: { body: { canManage: true, service: connector("HubSpot", ["oauth"]), accounts: [] } },
  });
  // A computer has a page for a service and a dialog for the rest: see the tests of the tools in a wide window.
  if (wide(app)) return;
  await app.press("id:service-hubspot");
  await app.press("role:button[Someone else runs it? Ask them]");
  await app.press("id:ask-colleague >> text:Ben");
  await app.press("role:button[Copy message]");
  await app.waitFor("role:button[Copied]");
  expect(app.clipboard()).toContain(`${SERVER}/connector/hubspot?org=org`);
  await app.press("role:button[Close]");
  await app.waitFor("id:service-hubspot >> text:Asked");
});

test("adds an API with its key on a phone", async () => {
  const saved: unknown[] = [];
  let apis: CustomApiList["apis"] = [];
  const app = await openTools({
    ...ADDED,
    [`GET ${CONNECTORS}`]: catalog(TOOLS),
    [`GET ${ORG}/custom-apis`]: () => ({ body: { canManage: true, apis } satisfies CustomApiList }),
    [`POST ${ORG}/custom-apis`]: (request: Request) => {
      saved.push(bodyOf(request));
      apis = [{ id: "erp", name: "Stock", baseUrl: "https://stock.green.test/v1" }];
      return { status: 201, body: {} };
    },
  });
  // A computer has a page for a service and a dialog for the rest: see the tests of the tools in a wide window.
  if (wide(app)) return;
  await app.press("role:button[Tools]");
  await app.press("text:APIs");
  await app.press("text:Add an API");
  await app.type("label:Tool name", "Stock");
  await app.type("label:API address", "stock.green.test/v1");
  await app.type("label:API key", "secret");
  await app.press("id:not-listed >> role:button[Connect]");
  await app.waitFor("text:stock.green.test");
  expect(saved).toHaveLength(1);
});

/** Opens the members in a wide window, where they are a table. */
async function openMembers(network: object, role = "admin") {
  const app = await openHome({
    ...hello().network, [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role }], user: { name: "Ann Lee", image: null } } satisfies MemberContext }, [`GET ${SLACK}`]: connected,
    [`GET ${ORG}/members`]: { body: { members: [member("Ann Lee", role), { ...member("Ben Sun"), user: { name: "Ben Sun", email: "u1@slack.invalid", image: null } }] } satisfies MemberList },
    ...network,
  });
  if (!await sized(app.setViewport(1280, 800))) return null;
  await app.press("id:team-pill");
  const item = `role:menuitem[${role === "admin" ? "Members and invitations" : "Members"}]`;
  await app.waitFor(item);
  await app.press(item);
  await app.waitFor("id:team");
  return app;
}
const INVITES = `GET ${SERVER}/api/auth/organization/list-invitations?organizationId=org`;

test("lists the members with their roles, and those who were invited with a reminder or a way to take it back", async () => {
  let people: SlackPerson[] = [{ ...person(1, "invited"), remindable: true }, { ...person(2, "invited"), remindable: true }, person(3, "invited")];
  let emails = [{ id: "mail", email: "dan@green.test", status: "pending", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, { id: "old", email: "eve@green.test", status: "accepted", expiresAt: "2026-12-01T09:00:00Z" }];
  const written: unknown[] = [];
  const app = await openMembers({
    [`GET ${SLACK}/people`]: () => ({ body: { people, message: "Hi" } satisfies SlackPeople }),
    [`POST ${SLACK}/people`]: (request: Request) => {
      const { ids } = bodyOf(request) as { ids: string[] };
      written.push(ids);
      people = people.map((one) => ids.includes(one.id) ? { ...one, remindable: undefined } : one);
      return { body: { sent: ids, failed: [] } };
    },
    [INVITES]: () => ({ body: emails }),
    [`POST ${SERVER}/api/auth/organization/cancel-invitation`]: (request: Request) => { written.push(bodyOf(request)); emails = []; return { body: {} }; },
  });
  if (!app) return;
  await app.waitFor("id:team >> text:ann@green.test");
  // Whoever came from Slack has no address here, and the app they use instead.
  expect(app.count("id:team >> text:Slack")).toBe(1);
  expect(app.texts().join(" ")).not.toContain("slack.invalid");
  await app.waitFor("role:radio[Invites 4]");
  await app.type("id:people-search", "ben");
  await app.waitFor("id:team >> text:ann@green.test", { state: "gone" });
  await app.clear("id:people-search");

  await app.press("role:radio[Invites 4]");
  expect(app.count("id:team >> text:eve@green.test")).toBe(0);
  await app.press("role:button[Remind Person 1]");
  await app.waitFor("id:team >> text:Reminded");
  // One is left, so nobody needs to remind them all.
  await app.waitFor("role:button[Remind everyone]", { state: "gone" });
  await pressAndAnswer(app, "role:button[Revoke dan@green.test]", "Revoke");
  await app.waitFor("id:team >> text:dan@green.test", { state: "gone" });
  expect(written).toEqual([["U1"], { invitationId: "mail" }]);
});

test("sends an invitation that ran out again in place of the old one, and says at its row when that fails", async () => {
  const until = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  let emails = [{ id: "late", email: "dan@green.test", role: "member", status: "pending", expiresAt: until(-1) }, { id: "mail", email: "eve@green.test", role: "member", status: "pending", expiresAt: until(3) }];
  const written: unknown[] = [];
  const app = await openMembers({
    [`GET ${SLACK}/people`]: { body: { people: [], message: "Hi" } satisfies SlackPeople },
    [INVITES]: () => ({ body: emails }),
    [`POST ${SERVER}/api/auth/organization/invite-member`]: (request: Request) => {
      written.push(bodyOf(request));
      if (written.length === 1) return { status: 500, body: {} };
      emails = [{ ...emails[0]!, id: "again", expiresAt: until(7) }, ...emails];
      return { body: { id: "again" } };
    },
    [`POST ${SERVER}/api/auth/organization/cancel-invitation`]: (request: Request) => {
      const { invitationId } = bodyOf(request) as { invitationId: string };
      written.push(invitationId);
      emails = emails.filter(({ id }) => id !== invitationId);
      return { body: {} };
    },
  });
  if (!app) return;
  await app.press("role:radio[Invites 2]");
  await app.waitFor("id:invite-row >> text:Expired");
  expect([app.count("role:button[Send again eve@green.test]"), app.count("role:button[Revoke dan@green.test]")]).toEqual([0, 1]);
  await app.press("role:button[Send again dan@green.test]");
  await app.waitFor("id:invite-row >> text:Couldn't send it again. Try once more.");
  await app.press("role:button[Send again dan@green.test]");
  await app.waitFor("id:invite-row >> text:Expired", { state: "gone" });
  const invite = { email: "dan@green.test", role: "member", organizationId: "org", resend: true };
  expect(written).toEqual([invite, invite, "late"]);
  expect(app.count("role:radio[Invites 2]")).toBe(1);
});

test("shows a member who is no admin the team, without the invitations", async () => {
  const app = await openMembers({}, "member");
  if (!app) return;
  await app.waitFor("id:team >> text:ann@green.test");
  expect(app.count("role:button[Invite people]")).toBe(0);
  expect(app.count("role:radio[Members 2]")).toBe(0);
});

test("invites from Slack with everyone chosen, by email, and with a link", async () => {
  let people = [person(1, "new"), person(2, "new"), person(3, "new")];
  let token: string | null = null;
  let down = true;
  const written: unknown[] = [];
  const app = await openMembers({
    [`GET ${SLACK}/people`]: () => ({ body: { people, message: "Hi" } satisfies SlackPeople }),
    [`POST ${SLACK}/people`]: (request: Request) => {
      const { ids } = bodyOf(request) as { ids: string[] };
      written.push(ids);
      people = people.map((one) => ids.includes(one.id) ? { ...one, state: "invited" } : one);
      return { body: { sent: ids, failed: [] } };
    },
    [INVITES]: { body: [] },
    [`POST ${SERVER}/api/auth/organization/invite-member`]: (request: Request) => {
      const body = bodyOf(request);
      written.push(body);
      return body.email === "eve@green.test" ? { status: 400, body: { code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION" } } : { body: {} };
    },
    [`GET ${ORG}/invite-link`]: () => down ? { status: 500, body: {} } : { body: { token } },
    [`POST ${ORG}/invite-link`]: () => { token = "green-1"; return { body: { token } }; },
    [`DELETE ${ORG}/invite-link`]: () => { token = null; return { body: { token } }; },
  });
  if (!app) return;
  await app.press("role:button[Invite people]");
  await app.waitFor("id:invite-dialog >> text:Everyone, 3 people");
  // The link did not load. Only its own part says so.
  await app.press("role:radio[Invite link]");
  await app.waitFor("id:invite-dialog >> text:Couldn't load this");
  await app.press("role:radio[From Slack]");
  await app.waitFor("id:invite-dialog >> text:Everyone, 3 people");
  expect(app.count("text:Couldn't load this")).toBe(0);
  await app.press("role:button[Clear]");
  expect(app.enabled("role:button[Choose people]")).toBe(false);
  await app.press("role:button[Select all]");
  await app.press("id:invite-dialog >> text:Person 2");
  await app.press("role:button[Invite 2 people]");
  // Whoever is invited now stands in the list behind the dialog.
  await app.waitFor("id:invite-dialog", { state: "gone" });
  await app.waitFor("role:radio[Invites 2]");
  await app.waitFor("id:team >> text:Person 1");

  await app.press("role:button[Invite people]");
  await app.press("role:radio[Email]");
  await app.type("label:Emails", ",；");
  await app.press("role:button[Send invitations]");
  await app.waitFor("id:invite-dialog >> text:Enter their email address");
  expect(app.value("label:Emails")).toBe(",；");
  expect(written).toEqual([["U1", "U3"]]);
  await app.type("label:Emails", "Dan@green.test, eve");
  await app.press("role:button[Send invitations]");
  await app.waitFor("text:Not emails: eve");
  await app.type("label:Emails", "@green.test");
  await app.press("role:button[Send invitations]");
  await app.waitFor("text:Not invited: eve@green.test. They may be on the team already.");
  // Only who got no invitation is left to try again, also for whoever closes this to look an address up.
  expect(app.value("label:Emails")).toBe("eve@green.test");
  await app.press("role:button[Cancel]");
  await app.waitFor("id:invite-dialog", { state: "gone" });
  await app.press("role:button[Invite people]");
  await app.waitFor("id:invite-dialog");
  expect(app.value("label:Emails")).toBe("eve@green.test");

  await app.press("role:radio[Invite link]");
  await app.waitFor("id:invite-dialog >> text:Couldn't load this");
  down = false;
  await app.press("role:button[Try again]");
  await app.press("role:button[Create link]");
  await app.press("role:button[Copy link]");
  await app.waitFor("role:button[Copied]");
  expect(app.clipboard()).toBe(`${SERVER}/join/green-1`);
  // Both ways to end a link that is out already ask first, in the dialog.
  await app.press("role:button[Turn off link]");
  await app.waitFor("id:link-ending >> text:Turn off the invite link?");
  await app.press("id:link-ending >> role:button[Cancel]");
  await app.waitFor("id:link-ending", { state: "gone" });
  expect([token, app.count("role:alertdialog")]).toEqual(["green-1", 0]);
  await app.press("role:button[Turn off link]");
  await app.press("id:link-ending >> role:button[Turn off link]");
  await app.waitFor("role:button[Create link]");
  expect(token).toBe(null);
  const invite = (email: string) => ({ email, role: "member", organizationId: "org" });
  expect(written).toEqual([["U1", "U3"], invite("dan@green.test"), invite("eve@green.test")]);
});

test("searches the docs on the server and reads on where the list ends", async () => {
  const doc = (id: string, title: string) => ({ id, title, kind: "doc" as const, creatorName: "Ann Lee", version: { createdAt: "2026-12-20T08:00:00Z" } });
  const asked: string[] = [];
  let down = true;
  const app = await openPlace("docs", "Docs", {
    [`GET ${ORG}/docs*`]: (request: Request) => {
      const params = new URL(request.url).searchParams;
      asked.push(`${params.get("query") ?? ""}:${params.get("offset") ?? 0}`);
      if (down) return { status: 500, body: {} };
      if (params.get("query")) return { body: { items: params.get("query") === "plan" ? [doc("plan", "Q3 plan")] : [], nextOffset: null, total: 1 } satisfies DocList };
      return { body: { items: params.get("offset") ? [doc("last", "The oldest")] : [doc("plan", "Q3 plan"), doc("week", "Week 51 sales")], nextOffset: params.get("offset") ? null : 50, total: 3 } satisfies DocList };
    },
  });
  await app.waitFor("text:Couldn't load this");
  down = false;
  await app.press("role:button[Try again]");
  await app.waitFor("id:docs >> text:Week 51 sales");
  await app.press("role:button[Show more]");
  await app.waitFor("id:docs >> text:The oldest");
  expect(app.count("role:button[Show more]")).toBe(0);
  await app.type("id:doc-search", "plan");
  await app.waitFor("id:docs >> text:Week 51 sales", { state: "gone" });
  // Android gets the letters one at a time. A slow one lets the page look for "pl" first, which finds nothing here.
  await app.waitFor("id:docs >> text:Q3 plan");
  await app.type("id:doc-search", "zz");
  await app.waitFor("text:No matching docs");
  expect(asked.slice(0, 3)).toEqual([":0", ":0", ":50"]);
  expect(asked.at(-1)).toBe("planzz:0");
});

test("starts a message with a skill, and only shows the details of one that is off", async () => {
  let down = true;
  const app = await openPlace("skills", "Skills", {
    [`GET ${ORG}/skills`]: () => down ? { status: 500, body: {} } : { body: {
      skills: [{ name: "weekly-sales-report", description: "Sums up the week", enabled: true }, { name: "price-check", description: "Compares prices", enabled: false }],
      managed: [{ name: "pdf", description: "Reads and writes PDF files", enabled: true, shadowed: false }, { name: "price-check", description: "Setall's own", enabled: true, shadowed: true }],
    } satisfies SkillList },
  });
  await app.waitFor("text:Couldn't load this");
  down = false;
  await app.press("role:button[Try again]");
  // One that is off cannot start a message, so its row is no button.
  expect(app.count("role:button[Weekly sales report Sums up the week]")).toBe(1);
  expect(app.count("role:button[Price check Off Compares prices]")).toBe(0);
  await app.press("role:button[Details Price check]");
  await app.press("role:button[Details PDF]");
  expect(app.openedUrls()).toEqual([`${SERVER}/skills/price-check?org=org`, `${SERVER}/skills/pdf?source=managed&org=org`]);
  // Setall uses the team's skill of that name, so its own is not another one.
  expect(app.count("id:provided-skills >> text:Price check")).toBe(0);
  await app.type("id:skill-search", "week");
  await app.waitFor("id:provided-skills", { state: "gone" });
  await app.type("id:skill-search", "zz");
  await app.waitFor("text:No matching skills");
  await app.clear("id:skill-search");
  await app.press("id:team-skills >> text:Weekly sales report");
  await app.waitUntil(() => app.value("id:composer")?.startsWith("/weekly-sales-report") === true);
});

test("shows what Setall sends the member from a service, and asks in its own window before it disconnects an account", async () => {
  let accounts = [account({ id: "mine", label: "Ann's inbox" })];
  const opening = openTools({
    ...ADDED,
    [`GET ${ORG}/jobs`]: jobs([job("mail", "Emails to answer", { service: "gmail", task: task({ schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5, 6, 7] } }) })]),
    [`GET ${CONNECTORS}`]: catalog(TOOLS, true, KINDS),
    [`GET ${CONNECTORS}/gmail/accounts`]: () => ({ body: { canManage: true, service: connector("Gmail", ["oauth"]), accounts } }),
    [`DELETE ${CONNECTORS}/gmail/accounts/mine`]: () => { accounts = []; return { body: {} }; },
  }, { platform: "macos", width: 1280, height: 800 });
  if (!await sized(opening)) return;
  const app = await opening;
  await app.press("id:service-gmail");
  await app.waitFor("id:service-updates >> text:Emails to answer");
  await app.press("role:button[Disconnect Ann's inbox]");
  await app.waitFor("role:alertdialog");
  // One window asks, whatever page it is about.
  expect(app.count("role:alertdialog")).toBe(1);
  await app.press("role:alertdialog >> role:button[Cancel]");
  await app.waitFor("role:button[Cancel]", { state: "gone" });
  expect(accounts).toHaveLength(1);
  await app.press("role:button[Disconnect Ann's inbox]");
  await app.press("role:alertdialog >> role:button[Disconnect]");
  await app.waitFor("text:No accounts yet.");
  await app.waitFor("role:alertdialog", { state: "gone" });
  await app.press("role:button[Change Emails to answer]");
  await app.waitUntil(() => app.accessibility("id:job-mail")?.selected === true);
});

test("deletes the account with the code from the email, and not with a wrong one", async () => {
  const asked: unknown[] = [];
  const app = await openHome({
    ...hello().network,
    [`GET ${SERVER}/api/me/deletion-preview`]: { body: {
      canDelete: true, blockedOrgs: [], billingBlockedOrgs: [], orgsToDelete: [{ id: "org", name: "Green Foods" }], verificationMode: "email_otp", sessionFresh: false,
    } satisfies AccountDeletion },
    [`POST ${SERVER}/api/me/deletion-code`]: { body: {} },
    [`GET ${SERVER}/api/auth/get-session`]: { body: { user: { id: "ann", email: "ann@green.test", timeZone: "UTC", locale: "en" } } },
    [`DELETE ${SERVER}/api/me`]: (request: Request) => {
      const body = bodyOf(request);
      asked.push(body);
      return body.code === "123456" ? { body: {} } : { status: 400, body: { error: "invalid_or_expired_code" } };
    },
  });
  await app.press(wide(app) ? "role:button[Settings]" : "role:button[Your account]");
  if (wide(app)) {
    await app.waitFor("id:settings-account");
    await app.press("id:settings-account");
  }
  await app.press(wide(app) ? "role:button[Delete account]" : "text:Delete account");
  await app.waitFor("text:These teams go with it: Green Foods");
  await app.press("role:button[Email me a code]");
  await app.waitFor("text:Sent to ann@green.test");
  if (wide(app)) expect(app.count("role:button[Cancel]")).toBe(1);
  await app.type("label:Code from your email", "000000");
  await app.press("role:button[Delete for good]");
  await app.waitFor("text:That code isn't right. Check your email, or send a new one.");
  await app.clear("label:Code from your email");
  await app.type("label:Code from your email", "123456");
  await app.press("role:button[Delete for good]");
  await app.waitFor("role:button[Continue in your browser]");
  expect(asked.at(-1)).toEqual({ acknowledgeOrgsToDelete: ["org"], code: "123456" });
  expect(app.storage()[`token:${SERVER}`]).toBe(undefined);
});
