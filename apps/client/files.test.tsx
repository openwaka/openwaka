import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, DocList, JobList, MemberContext, WorkspaceEntry, WorkspaceListing } from "../../packages/protocol/src/api";
import config from "./nsh.json";

// Headless only: the platforms' test hosts have no share sheet or save dialog that a test can answer.
const SERVER = "https://waka.test";
type Network = Exclude<NonNullable<NonNullable<Parameters<typeof open>[1]>["network"]>, string>;
type Routes = { [route: string]: Network[keyof Network] };

const PHONE = { platform: "ios", width: 402, height: 874 } as const;
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;
const NARROW = { platform: "macos", width: 680, height: 520 } as const;
/** The page alone: as wide as beside the sidebar of the narrowest window, and with just enough room for the size and the date in columns of their own. */
const [SLIM, WINDOWS] = [{ platform: "macos", width: 464, height: 520 }, { platform: "windows", width: 680, height: 520 }] as const;

const dir = (name: string): WorkspaceEntry => ({ name, kind: "directory", size: null, updatedAt: null });
const file = (name: string, size = 2048, path?: string): WorkspaceEntry => ({ name, ...(path && { path }), kind: "file", size, updatedAt: "2026-12-20T08:00:00Z" });
const listing = (entries: WorkspaceEntry[], next: string | null = null) => ({ body: { available: true, entries, next } satisfies WorkspaceListing });
const TOP = listing([dir("inbox"), dir("outputs")]);
const context = (orgId = "org") => ({ body: { orgId, organizations: [{ id: "org", name: "Green Foods", role: "admin" }, { id: "two", name: "Blue Foods", role: "member" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext });
/** The head of a GIF, 3072 by 1536: a test's server sends only text. The client goes by what a file holds, and not by its name. */
const PICTURE = "GIF89a\u0000\u000c\u0000\u0006\u0000\u0000\u0000;";

type Answer = Exclude<Network[keyof Network], (...args: never[]) => unknown>;
/** A server with these folders, by space and path: `team/outputs`. `asked` gets each part that was read of one. */
function folders(of: Record<string, Answer | ((cursor: string | null) => Answer | Promise<Answer>)>, asked: string[] = [], team = "org"): Routes {
  return {
    [`GET ${SERVER}/api/orgs/${team}/workspace-files?*`]: async ({ url }) => {
      const { searchParams } = new URL(url);
      const key = `${searchParams.get("space")}/${searchParams.get("path")!.replace(/^workspace\/?/, "")}`;
      const cursor = searchParams.get("cursor");
      asked.push(cursor ? `${key}@${cursor}` : key);
      const answer = of[key] ?? (key.endsWith("/") ? TOP : { status: 404, body: { error: "not_found" } });
      return typeof answer === "function" ? await answer(cursor) : answer;
    },
  };
}
const download = (answer: Network[keyof Network], team = "org"): Routes => ({ [`GET ${SERVER}/api/orgs/${team}/workspace-files/download?*`]: answer });

/** Opens the files of a member who is in two teams. */
async function start(device: typeof PHONE | typeof COMPUTER | typeof NARROW, network: Routes, locale = "en") {
  const app = await open("./App.tsx", {
    ...device, storage: { server: SERVER, token: "session.signature", "welcomed:org": "1", "welcomed:two": "1" }, locale, localeSettings: { languages: [locale] },
    network: {
      ...network,
      [`GET ${SERVER}/api/me/context*`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }, { id: "two", name: "Blue Foods", role: "member" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
      [`POST ${SERVER}/api/auth/organization/set-active`]: { body: {} },
      [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: "Hello." }] }], pending: [], handled: ["hello"] } satisfies ChatHistory },
      ...Object.fromEntries(["org", "two"].map((team) => [`GET ${SERVER}/api/orgs/${team}/jobs`, { body: { mine: [], team: [] } satisfies JobList }])),
    },
  });
  await app.waitFor("id:ask");
  await enter(app, locale === "en" ? ["Your account", "Files"] : ["你的账号", "文件"]);
  return app;
}
async function enter(app: App, [account, files] = ["Your account", "Files"]) {
  if (app.count("id:sidebar")) await app.press("id:nav-files");
  else {
    await app.press(`role:button[${account}]`);
    await app.press(`id:account-panel >> role:button[${files}]`);
    // Until it has slid away, it covers the page.
    await app.waitFor("id:account-panel", { state: "gone" });
  }
  await app.waitFor("id:files");
}
/** Goes into the folder of what Setall made, which has a row of its own at the top. */
async function made(app: App) {
  await app.press("role:button[Made by Setall]");
  await app.waitFor("role:button[Made by Setall]", { state: "gone" });
}
const rows = (app: App) => app.texts("id:files >> role:button");

/** The most that NSH writes into a file. */
const MOST = 64 * 1024 * 1024;
/** The files on a device that a test can use (files.fixture.tsx). The app starts signed out and with the server of a developer there. */
const LOCAL = "http://localhost:3000";
async function device(of: typeof PHONE | typeof COMPUTER | typeof SLIM | typeof WINDOWS, folder: () => Answer, answer: Network[keyof Network], language = "en") {
  const app = await open("./files.fixture.tsx", { ...of, localeSettings: { languages: [language] }, network: {
    [`GET ${LOCAL}/api/me/context*`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
    [`POST ${LOCAL}/api/auth/organization/set-active`]: { body: {} },
    [`GET ${LOCAL}/api/orgs/org/workspace-files?*`]: () => folder(),
    [`GET ${LOCAL}/api/orgs/org/workspace-files/download?*`]: answer,
  } });
  await app.waitFor("id:file-row");
  return app;
}
/** Goes to each of these teams, one after another. */
async function visitTeams(app: App, ...teams: string[]) {
  for (const team of teams) {
    await app.press("role:button[Other team]");
    await app.waitFor(`text:in ${team} as first`);
  }
}
async function stored(app: App) {
  await app.press("role:button[Stored]");
  return app.texts().find((text) => text.startsWith("stored "));
}

test("leads from the two folders by name to what is in them, and back up over the trail", async () => {
  const app = await start(COMPUTER, folders({ "team/outputs": listing([file("sales.csv"), dir("2026-12")]), "team/outputs/2026-12": listing([file("week 51.pdf", 1_572_864)]) }));
  await app.waitFor("role:button[Received]");
  expect(app.texts("id:folder-row")).toEqual(["Received  inboxAttachments sent to Setall in chat.", "Made by Setall  outputsReports, sheets and other finished files."]);
  expect(app.count("id:crumbs")).toBe(0);
  await made(app);
  // The page answers before the server does.
  expect(app.texts("id:crumbs")).toEqual(["Team filesMade by Setall"]);
  await app.waitFor("id:file-row");
  expect([...app.texts("id:folder-row"), ...app.texts("id:file-row")]).toEqual(["2026-12", "sales.csv2 KBDec 20, 2026"]);
  expect(app.layout("id:folder-row")!.y < app.layout("id:file-row")!.y).toBe(true);
  await app.press("id:folder-row >> role:button");
  await app.waitFor("text:week 51.pdf");
  expect([app.texts("id:crumbs"), app.count("text:1.5 MB")]).toEqual([["Team filesMade by Setall2026-12"], 1]);
  expect(app.accessibility("id:nav-files")?.selected).toBe(true);

  // What was there stands there at once.
  await app.press("id:crumbs >> role:button[Back]");
  expect(app.count("text:sales.csv")).toBe(1);
  await app.press("id:folder-row >> role:button");
  await app.press("id:crumbs >> role:link[Made by Setall]");
  expect(app.count("text:sales.csv")).toBe(1);
  await app.press("id:crumbs >> role:link[Team files]");
  expect([app.count("id:folder-row"), app.count("id:crumbs")]).toEqual([2, 0]);
});

test("puts each folder over the last one on a phone, whose own way back leads up", async () => {
  const app = await start(PHONE, folders({ "team/outputs": listing([dir("2026-12"), file("sales.csv")]), "team/outputs/2026-12": listing([file("week 51.pdf")]) }));
  await app.waitFor("role:button[Made by Setall]");
  await app.press("role:button[Made by Setall]");
  await app.waitFor("text:sales.csv");
  expect([app.count("role:header[Made by Setall]"), app.count("text:Team files"), app.count("role:radio[Only you]"), app.count("id:crumbs")]).toEqual([1, 1, 0, 0]);
  await app.press("id:folder-row >> role:button");
  await app.waitFor("text:week 51.pdf");
  expect([app.count("role:header[2026-12]"), app.count("role:button[Made by Setall]")]).toEqual([1, 1]);
  await app.back();
  await app.waitFor("role:header[Made by Setall]");
  await app.press("role:button[Files]");
  await app.waitFor("role:header[Files]");
  await app.back();
  await app.waitFor("id:ask");
  expect(app.count("id:files")).toBe(0);
});

test("reads on while a large folder is scrolled, past a part with nothing to show, and tries a part again", async () => {
  const asked: string[] = [];
  let down = true;
  const part = (from: number, count = 100) => Array.from({ length: count }, (_, index) => file(`report ${from + index}.csv`));
  const app = await start(COMPUTER, folders({
    "team/outputs": (cursor) => cursor === null ? listing(part(100), "b") : cursor === "b" ? listing([], "c") : cursor === "c" ? listing([file("report 199.csv"), ...part(200)], "d") : down ? { status: 503 } : listing([file("the last.csv")]),
  }, asked));
  await made(app);
  await app.waitFor("text:report 199.csv");
  await app.wait(200);
  expect(asked.filter((path) => path.startsWith("team/outputs"))).toEqual(["team/outputs"]);
  await app.wheel("id:file-row >> nth=5", { y: 5_400 });
  await app.waitFor("text:report 299.csv");
  expect([asked.at(-1), app.count("text:report 199.csv")]).toEqual(["team/outputs@c", 1]);
  await app.wheel("id:file-row >> nth=90", { y: 9_000 });
  await app.waitFor("text:Couldn't load this");
  await app.wait(200);
  // Only the member tries again.
  expect(asked.filter((path) => path.endsWith("@d")).length).toBe(1);
  down = false;
  await app.press("role:button[Try again]");
  await app.waitFor("text:the last.csv");
  expect([app.count("id:file-row"), app.count("text:Couldn't load this"), app.count("id:more")]).toEqual([201, 0, 0]);
});

test("keeps what only the member sees apart from the team's files, however late it comes", async () => {
  let answer = () => {};
  const late = new Promise<void>((resolve) => { answer = resolve; });
  const app = await start(COMPUTER, folders({ "personal/": async () => { await late; return TOP; }, "personal/outputs": listing([file("my salary.csv")]), "team/outputs": listing([file("sales.csv")]) }));
  await app.waitFor("id:folder-row");
  await app.press("role:radio[Only you]");
  // The rows of the other space do not stand under this one's name.
  expect([app.count("id:folder-row"), app.count("id:skeleton")]).toEqual([0, 1]);
  await app.press("role:radio[Team files]");
  expect(app.count("id:folder-row")).toBe(2);
  answer();
  await app.press("role:radio[Only you]");
  await app.waitFor("id:folder-row");
  await made(app);
  await app.waitFor("text:my salary.csv");
  expect(app.texts("id:crumbs")).toEqual(["Only youMade by Setall"]);
  // From within a folder, the other space begins at its top.
  await app.press("role:radio[Team files]");
  expect([app.count("text:my salary.csv"), app.count("id:crumbs"), app.count("id:folder-row")]).toEqual([0, 0, 2]);
  await made(app);
  await app.waitFor("text:sales.csv");
  expect(app.count("text:my salary.csv")).toBe(0);
});

test("leaves nothing of a team behind when the member goes to another", async () => {
  const [one, two]: string[][] = [[], []];
  let answer = () => {};
  const late = new Promise<void>((resolve) => { answer = resolve; });
  const app = await start(COMPUTER, { ...folders({ "team/outputs": listing([file("green.csv"), dir("green")]), "team/outputs/green": async () => { await late; return listing([file("green 2.csv")]); } }, one), ...folders({ "team/outputs": listing([file("blue.csv")]) }, two, "two") });
  await made(app);
  await app.waitFor("text:green.csv");
  await app.press("id:folder-row >> role:button");
  await app.press("id:team-pill");
  await app.waitFor("role:menuitemradio[Blue Foods]");
  await app.press("role:menuitemradio[Blue Foods]");
  await app.waitFor("id:files", { state: "gone" });
  answer();
  await enter(app);
  await app.waitFor("id:folder-row");
  expect(app.count("id:crumbs")).toBe(0);
  await made(app);
  await app.waitFor("text:blue.csv");
  expect([app.texts("id:files").join().includes("green"), two]).toEqual([false, ["team/", "team/outputs"]]);
});

test("says why there is nothing to see, and what to do about it", async () => {
  const states: { answer: Answer; texts: string[]; retry: boolean; offline?: boolean }[] = [
    { answer: listing([]), texts: ["No files yet", "Ask Setall in chat to save a file here."], retry: false },
    { answer: { body: { available: false, entries: [], next: null } }, texts: ["No file storage", "This installation has no workspace storage. Ask your deployment admin to enable it, then ask Setall to save a file."], retry: false },
    // The server says no more to whoever may not see a folder than that it is not there.
    { answer: { status: 404, body: { error: "not_found" } }, texts: ["Files are unavailable. Check your team and access, then retry."], retry: true },
    { answer: { status: 500 }, texts: ["Couldn't load this"], retry: true },
    { answer: { status: 500 }, texts: ["No internet. Try again once you're back online."], retry: true, offline: true },
  ];
  for (const of of [COMPUTER, PHONE]) for (const { answer, texts, retry, offline } of states) {
    let now = answer;
    const app = await start(of, folders({ "team/outputs": () => now }));
    await app.waitFor("role:button[Made by Setall]");
    if (offline) await app.setNetworkState({ kind: "none" });
    await app.press("role:button[Made by Setall]");
    for (const text of texts) await app.waitFor(`text:${text}`);
    expect(app.count("role:button[Try again]")).toBe(retry ? 1 : 0);
    if (!retry) continue;
    now = listing([file("sales.csv")]);
    await app.press("role:button[Try again]");
    await app.waitFor("text:sales.csv");
    expect(app.count("role:button[Try again]")).toBe(0);
  }
  const app = await start(COMPUTER, folders({ "team/inbox": listing([]) }));
  await app.press("role:button[Received]");
  await app.waitFor("text:Attachments sent to Setall in chat.");
});

test("saves a file where the person says, and says beside it why that did not work", async () => {
  let [status, release] = [503, () => {}];
  // There is more of the folder than one read brings.
  let folder: Answer = listing([file("sales.csv"), file("other.csv"), ...Array.from({ length: 98 }, (_, index) => file(`report ${index}.csv`))], "b");
  const app = await device(COMPUTER, () => folder, async () => { await new Promise<void>((resolve) => { release = resolve; }); return status === 200 ? { body: "a;b" } : { status, body: {} }; });
  const row = "id:file-row >> nth=0";
  // They close the dialog.
  await app.press(`${row} >> role:button`);
  await app.waitFor("text:asked for sales.csv");
  expect(app.requests().filter(({ url }) => url.includes("/download")).length).toBe(0);
  await app.press(`${row} >> role:button`);
  await app.waitFor("text:Downloading…");
  // Once is enough.
  await app.press(`${row} >> role:button`);
  release();
  await app.waitFor("text:Couldn't download this file.");
  expect([app.count("id:lost"), app.count(`${row} >> text:2 KB`), app.requests().filter(({ url }) => url.includes("/download")).length]).toEqual([1, 1, 1]);
  status = 200;
  await app.press("role:button[Try again sales.csv]");
  await app.waitFor("text:Downloading…");
  expect(app.count("id:lost")).toBe(0);
  release();
  await app.waitFor("text:Couldn't save it there. Choose another place.");
  await app.press("role:button[Try again sales.csv]");
  await app.waitFor("text:Downloading…");
  release();
  await app.waitFor("text:Saved");
  await app.waitFor("text:wrote /desk/sales.csv: a;b");
  // The row stays as it is until they press it again. A dialog that they close changes nothing.
  await app.wait(2_500);
  await app.press("role:button[Show in Finder sales.csv]");
  await app.waitFor("text:showed /desk/sales.csv");
  await app.press(`${row} >> role:button >> nth=0`);
  await app.waitFor("text:asked for sales.csv");
  expect([app.count("text:Saved"), app.requests().filter(({ url }) => url.includes("/download")).length]).toEqual([1, 3]);

  // Someone has deleted the other one since.
  status = 404;
  await app.press("id:file-row >> nth=1 >> role:button");
  await app.waitFor("text:Downloading…");
  release();
  await app.waitFor("text:This file was deleted or moved.");
  folder = { status: 503 };
  await app.press("role:button[Refresh the list other.csv]");
  await app.waitFor("text:Couldn't load this");
  // Another try reads the list again, and not what follows it.
  folder = listing([file("sales.csv")]);
  await app.press("role:button[Try again]");
  await app.waitFor("text:other.csv", { state: "gone" });
  expect([app.count("id:lost"), app.count("text:Couldn't load this"), app.texts("id:file-row")]).toEqual([0, 0, ["sales.csvSavedShow in Finder"]]);
});

test("leads to a saved file in the file manager, and says why it cannot", async () => {
  for (const [of, language, show, saved] of [[COMPUTER, "en", "Show in Finder", "Saved"], [SLIM, "zh-CN", "在 Finder 中显示", "已保存"], [SLIM, "pt-BR", "Mostrar no Finder", "Salvo"], [WINDOWS, "en", "Show in folder", "Saved"], [WINDOWS, "de", "Im Ordner anzeigen", "Gespeichert"]] as const) {
    const app = await device(of, () => listing([file("desk Sales of all shops in the north and the south.csv"), file("deep.csv")]), { body: "a;b" }, language);
    const heights = () => [0, 1].map((at) => app.layout(`id:file-row >> nth=${at}`)!.height);
    const before = heights();
    for (const at of [0, 1]) {
      await app.press(`id:file-row >> nth=${at} >> role:button`);
      await app.waitFor(`id:file-row >> nth=${at} >> text:${saved}`);
    }
    // Nothing moves, and all of it fits.
    expect(heights()).toEqual(before);
    const [row, button] = [app.layout("id:file-row >> nth=0")!, app.layout(`role:button[${show} desk Sales of all shops in the north and the south.csv]`)!];
    expect(button.x + button.width < row.x + row.width - 40).toBe(true);
    await app.press(`role:button[${show} desk Sales of all shops in the north and the south.csv]`);
    await app.waitFor("text:showed /desk/desk Sales of all shops in the north and the south.csv");
    if (language !== "en") continue;

    await app.press(`role:button[${show} deep.csv]`);
    await app.waitFor("text:It's saved, but its folder didn't open.");
    await app.press("text:Tidy");
    // It is still the file that they look for, and not another download.
    await app.press("role:button[Try again deep.csv]");
    await app.waitFor("text:The saved file was moved or deleted.");
    await app.press("role:button[Download again deep.csv]");
    await app.waitFor(`id:file-row >> nth=1 >> text:${saved}`);
    expect([app.count("id:lost"), app.requests().filter(({ url }) => url.includes("/download")).length]).toEqual([0, 3]);
  }
});

test("says how much of a file has come, and writes files one after another", async () => {
  const film = { body: "a".repeat(420), parts: [{ body: "b".repeat(580), delay: 1_000 }] };
  for (const [language, coming, part] of [["en", "Downloading…", "42%"], ["de", "Wird heruntergeladen…", "42 %"]] as const) {
    const app = await device(COMPUTER, () => listing([file("one film.mp4", 1_000), file("two film.mp4", 1_000)]), film, language);
    for (const at of [0, 1]) await app.press(`id:file-row >> nth=${at} >> role:button`);
    for (const at of [0, 1]) await app.waitFor(`id:file-row >> nth=${at} >> text:${part}`);
    expect(app.count(`text:${coming}`)).toBe(2);
    for (const name of ["one", "two"]) await app.waitFor(`text:wrote /${name}/${name} film.mp4: ${film.body}${film.parts[0]!.body}`);
    expect([app.count("id:lost"), app.count(`text:${part}`), app.count(`text:${coming}`)]).toEqual([0, 0, 0]);
  }
});

test("leaves no part of a file on a full disk", async () => {
  const app = await device(COMPUTER, () => listing([file("full.csv")]), { body: "a;b" });
  await app.press("id:file-row >> role:button");
  await app.waitFor("text:Couldn't save it there. Choose another place.");
  expect(app.count("text:removed /full.csv/full.csv")).toBe(1);
});

test("says that a file is saved to whoever has left the page, with the way to it", async () => {
  let [release, status] = [() => {}, 200];
  const start = async (name = "desk.csv", language = "en") => {
    const app = await device(COMPUTER, () => listing([file(name)]), async () => { await new Promise<void>((resolve) => { release = resolve; }); return { status, body: "a;b" }; }, language);
    await app.press("id:file-row >> role:button");
    await app.waitFor(`text:${language === "en" ? "Downloading…" : "正在下载…"}`);
    await app.press("text:Away");
    release();
    return app;
  };
  const app = await start();
  await app.waitFor("text:Saved “desk.csv”");
  await app.press("role:button[Show in Finder]");
  await app.waitFor("text:showed /desk.csv/desk.csv");
  // It goes with the team. While it still stands, its button does nothing any more, even if the member is back.
  const other = await start();
  await other.waitFor("text:Saved “desk.csv”");
  await visitTeams(other, "two", "org");
  await other.press("role:button[Show in Finder]");
  await other.wait(300);
  expect(other.count("text:wrote /desk.csv/desk.csv: a;b")).toBe(1);
  status = 503;
  const failed = await start();
  await failed.waitFor("text:Couldn't download “desk.csv”");
  await failed.press("role:button[Start over]");
  await failed.waitFor("role:alert", { state: "gone", timeout: 1_000 });
  // Of a long name the message leaves out the end, and not that the file is saved. This one would fit if a line could begin with ".numbers".
  status = 200;
  await (await start("十二月的店铺全景销售表.numbers", "zh-CN")).waitFor("text:/^“十二月.*…”已保存$/");
});

test("asks once for the place of a file, however often it is pressed", async () => {
  const app = await device(COMPUTER, () => listing([file("sales.csv")]), { body: "a;b" });
  await app.press("role:button[Hold]");
  // The person closes the first dialog. A second one would have a place for the file.
  for (let press = 0; press < 2; press++) await app.press("id:file-row >> role:button");
  await app.press("role:button[Go on]");
  await app.wait(300);
  expect([app.count("text:asked for sales.csv"), app.count("id:lost"), app.requests().filter(({ url }) => url.includes("/download")).length]).toEqual([1, 0, 0]);
});

test("hands a file to the apps of a phone", async () => {
  const urls: string[] = [];
  const app = await device(PHONE, () => listing([file("Q3 plan.pdf", 3, "ab/Q3 plan.pdf")]), ({ url }) => { urls.push(url); return { body: "pdf" }; });
  await app.press("id:file-row >> role:button");
  await app.waitFor("text:shared Q3 plan.pdf: pdf");
  const { searchParams } = new URL(urls[0]!);
  expect([searchParams.get("space"), searchParams.get("path"), urls.length, app.count("text:Downloading…"), app.count("id:lost")]).toEqual(["team", "workspace/outputs/ab/Q3 plan.pdf", 1, 0, 0]);
});

test("hands one file after another to the apps of a phone, and takes none away that an app still reads", async () => {
  const names = ["one.pdf", "two.pdf", "three.pdf"];
  const app = await device(PHONE, () => listing(names.map((name) => file(name))), { body: "pdf" });
  for (const at of names.keys()) await app.press(`id:file-row >> nth=${at} >> role:button`);
  await app.waitFor(`text:${names.map((name) => `shared ${name}: pdf`).join("; ")}`, { timeout: 10_000 });
  // Those before the last one do not stay.
  expect([app.count("text:Downloading…"), app.count("id:lost")]).toEqual([0, 0]);
  await app.press("id:file-row >> nth=1 >> role:button");
  await app.waitFor("text:wrote own/two.pdf: pdf");
  expect(await stored(app)).toBe("stored old.pdf, own/, own/three.pdf, own/, own/two.pdf");
  // The next team finds none of them, and nothing of an earlier version either.
  await app.press("role:button[Start over]");
  expect(await stored(app)).toBe("stored nothing");
});

test("hands on two files of the same name, each with what is in it, however late an app reads them", async () => {
  const app = await device(PHONE, () => listing(["may", "june"].map((folder) => file("report.pdf", 3, `${folder}/report.pdf`))),
    ({ url }) => ({ body: new URL(url).searchParams.get("path")!.includes("/may/") ? "ONE" : "TWO" }));
  for (const at of [0, 1]) await app.press(`id:file-row >> nth=${at} >> role:button`);
  await app.waitFor("text:/^shared .*; shared /");
  expect(app.texts()).toContain("shared report.pdf: ONE; shared report.pdf: TWO");
});

test("leaves nothing on a phone of a file that it could not hand on", async () => {
  const app = await device(PHONE, () => listing([file("full.pdf")]), { body: "pdf" });
  await app.press("id:file-row >> role:button");
  await app.waitFor("id:lost >> text:No room left on this device. Free up some space first.");
  expect([app.count("role:button[Try again full.pdf]"), await stored(app)]).toEqual([1, "stored old.pdf"]);
});

test("stops for whoever leaves the page of a phone, and begins anew when they are back", async () => {
  const parts = { body: "a", parts: [{ body: "b", delay: 600 }, { body: "c", delay: 600 }] };
  const app = await device(PHONE, () => listing([file("Q3 plan.pdf", 3)]), parts);
  await app.press("id:file-row >> role:button");
  await app.waitFor("text:Downloading…");
  await app.press("role:button[Away]");
  await app.wait(1_500);
  await app.press("role:button[Away]");
  await app.waitFor("id:file-row");
  expect([app.count("text:Downloading…"), app.count("text:nothing"), app.count("id:lost")]).toEqual([0, 1, 0]);
  await app.press("id:file-row >> role:button");
  await app.waitFor("text:shared Q3 plan.pdf: abc");
});

test("does nothing with a file once the member is in another team", async () => {
  // While the dialog is open: no place is taken, nothing is read and nothing is written.
  const computer = await device(COMPUTER, () => listing([file("sales.csv")]), { body: "a;b" });
  const downloads = (app: App) => app.requests().filter(({ url }) => url.includes("/download")).length;
  await computer.press("id:file-row >> role:button");
  await computer.press("id:file-row >> role:button");
  await computer.waitFor("text:Couldn't save it there. Choose another place.");
  const before = downloads(computer);
  await computer.press("role:button[Hold]");
  await computer.press("role:button[Try again sales.csv]");
  await computer.waitFor("text:asked for sales.csv");
  await visitTeams(computer, "two");
  await computer.press("role:button[Go on]");
  await computer.wait(300);
  expect([downloads(computer) - before, computer.count("text:asked for sales.csv"), computer.count("text:Saved")]).toEqual([0, 1, 0]);

  // While a phone writes it: no app gets it, and it does not stay behind.
  for (const teams of [["two"], ["two", "org"]]) {
    const phone = await device(PHONE, () => listing([file("Q3 plan.pdf")]), { body: "pdf" });
    await phone.press("role:button[Hold]");
    await phone.press("id:file-row >> role:button");
    await phone.waitFor("text:Downloading…");
    await phone.wait(200);
    await visitTeams(phone, ...teams);
    await phone.press("role:button[Go on]");
    await phone.waitFor("text:removed own/Q3 plan.pdf");
    expect(await stored(phone)).toBe("stored old.pdf");
  }

  // While a phone makes the folder for it: it is not written at all, and the folder goes.
  for (const teams of [["two"], ["two", "org"]]) {
    const phone = await device(PHONE, () => listing([file("Q3 plan.pdf")]), { body: "pdf" });
    await phone.press("role:button[Hold folders]");
    await phone.press("id:file-row >> role:button");
    await phone.waitFor("text:Downloading…");
    await phone.wait(200);
    await visitTeams(phone, ...teams);
    await phone.press("role:button[Go on]");
    await phone.waitFor("text:made own");
    await phone.wait(500);
    // Had it been written, that or its removal would be the last thing said.
    expect([phone.count("text:made own"), phone.count("text:/^shared /"), await stored(phone)]).toEqual([1, 0, "stored old.pdf"]);
  }

  /** A computer whose downloads wait for `come`. */
  const waiting = async (...names: string[]) => {
    let come = () => {};
    const came = new Promise<void>((resolve) => { come = resolve; });
    const app = await device(COMPUTER, () => listing(names.map((name) => file(name))), async () => { await came; return { body: "a;b" }; });
    for (const at of names.keys()) await app.press(`id:file-row >> nth=${at} >> role:button`);
    await app.waitFor(`id:file-row >> nth=${names.length - 1} >> text:Downloading…`);
    await app.press("role:button[Hold]");
    come();
    await app.wait(300);
    return app;
  };
  // While it waits for another file to be written: that one is where it belongs, and this one is not written at all.
  const queue = await waiting("one.csv", "two.csv");
  await visitTeams(queue, "two");
  await queue.press("role:button[Go on]");
  await queue.waitFor("text:wrote /one.csv/one.csv: a;b");
  await queue.wait(500);
  expect([queue.count("text:wrote /one.csv/one.csv: a;b"), queue.count("text:Saved")]).toEqual([1, 0]);

  // While a computer writes it, for someone who has left the page: they do not hear of it any more.
  const away = await waiting("desk.csv");
  await away.press("role:button[Away]");
  await visitTeams(away, "two");
  await away.press("role:button[Go on]");
  await away.waitFor("text:wrote /desk.csv/desk.csv: a;b");
  await away.wait(300);
  expect(away.count("text:Saved “desk.csv”")).toBe(0);
});

test("finishes a download for whoever has only left the page, and not once they were in another team or signed out", async () => {
  const again = async (app: App) => { await app.press("role:button[Sign in again]"); await app.waitFor("text:in org as second"); };
  const stays = async () => {};
  for (const go of [stays, (app: App) => visitTeams(app, "two"), (app: App) => visitTeams(app, "two", "org"), again]) {
    let come = () => {};
    const came = new Promise<void>((resolve) => { come = resolve; });
    const app = await device(COMPUTER, () => listing([file("desk.csv")]), async () => { await came; return { body: "a;b" }; });
    await app.press("id:file-row >> role:button");
    await app.waitFor("text:Downloading…");
    await app.press("role:button[Away]");
    await go(app);
    come();
    await (go === stays ? app.waitFor("text:Saved “desk.csv”") : app.wait(600));
    expect([await stored(app), app.count("text:Saved “desk.csv”")]).toEqual(go === stays ? ["stored /desk.csv/desk.csv", 1] : ["stored nothing", 0]);
  }
});

test("leaves a file that this device cannot take to the browser, and says so before", async () => {
  const large = await start(COMPUTER, folders({ "team/outputs": listing([file("poster.png", 65 * 1024 * 1024), file("shop.png", 8 * 1024 * 1024)]) }));
  await made(large);
  await large.waitFor("id:file-row");
  await large.press("role:button[poster.png 65 MB Dec 20, 2026]");
  await large.waitUntil(() => large.openedUrls().length === 1);
  expect([new URL(large.openedUrls()[0]!).searchParams.get("path"), large.count("id:picture"), large.requests().filter(({ url }) => url.includes("/download")).length]).toEqual(["workspace/outputs/poster.png", 0, 0]);
  await large.press("role:button[shop.png 8 MB Dec 20, 2026]");
  await large.waitFor("id:picture");

  const app = await start(COMPUTER, folders({ "team/outputs": listing([file("a film.mp4", MOST + 1), file("sales.csv")]) }));
  await made(app);
  await app.waitFor("id:file-row");
  await app.press("role:button[a film.mp4 64 MB Dec 20, 2026]");
  const opened = new URL(app.openedUrls()[0]!);
  expect([opened.pathname, opened.searchParams.get("space"), opened.searchParams.get("path")]).toEqual(["/api/orgs/org/workspace-files/download", "team", "workspace/outputs/a film.mp4"]);
});

test("saves the largest file that NSH writes, and a picture that is too large to show", async () => {
  // The disk of the fixture takes any size. NSH 0.12 is the first that writes 64 MB, and nsh-extra has its number.
  const [major, minor] = config.dependencies["nsh-extra"].version.match(/\d+/g)!.map(Number);
  expect(major! > 0 || minor! >= 12).toBe(true);
  const app = await device(COMPUTER, () => listing([file("desk film.mp4", MOST), file("desk poster.png", 9 * 1024 * 1024)]), { body: "a" });
  for (const at of [0, 1]) {
    await app.press(`id:file-row >> nth=${at} >> role:button`);
    await app.waitFor(`id:file-row >> nth=${at} >> text:Saved`);
  }
  expect([app.count("id:picture"), app.openedUrls().length]).toEqual([0, 0]);
});

test("leaves a file to the browser that has grown too large since the list was read", async () => {
  const app = await device(COMPUTER, () => listing([file("desk film.mp4", 1024)]), { body: "a".repeat(MOST + 1) });
  await app.press("id:file-row >> role:button");
  await app.waitUntil(() => app.openedUrls().length === 1, { timeout: 20_000 });
  expect([new URL(app.openedUrls()[0]!).searchParams.get("path"), app.count("id:lost"), app.count("text:Downloading…"), await stored(app)]).toEqual(["workspace/outputs/desk film.mp4", 0, 0, "stored nothing"]);
});

test("reads an attachment only once a file is written, because NSH would refuse to hold both", async () => {
  let come = () => {};
  const came = new Promise<void>((resolve) => { come = resolve; });
  const app = await device(COMPUTER, () => listing([file("desk film.mp4", MOST)]), async () => { await came; return { body: "film" }; });
  await app.press("id:file-row >> role:button");
  await app.waitFor("text:Downloading…");
  await app.press("role:button[Hold]");
  come();
  await app.wait(300);
  await app.dropFiles("id:device", [new URL("./nsh.json", import.meta.url).href]);
  await app.wait(300);
  expect(app.count("text:nsh.json")).toBe(0);
  await app.press("role:button[Go on]");
  await app.waitFor("text:nsh.json");
  await app.waitFor("text:Saved");
  expect([app.count("text:Can't be read. Try the paperclip."), app.count("id:lost")]).toEqual([0, 0]);
});

test("shows a picture as large as the page, and comes back to the same place in the folder", async () => {
  let answer: object = { status: 503 };
  const entries = Array.from({ length: 60 }, (_, index) => file(`shop ${index}.png`));
  const app = await start(COMPUTER, { ...folders({ "team/outputs": listing(entries) }), ...download(() => answer as Answer) });
  await made(app);
  await app.waitFor("id:file-row");
  await app.scroll("id:file-row >> nth=5", 900);
  const y = app.layout("id:file-row >> nth=20")!.y;
  await app.press("id:file-row >> nth=20 >> role:button");
  await app.waitFor("id:picture >> text:Couldn't load this");
  expect([app.count("role:header[shop 20.png]"), app.count("text:2 KB · Dec 20, 2026"), app.accessibility("id:nav-files")?.selected]).toEqual([1, 1, true]);
  answer = { body: "no picture" };
  await app.press("role:button[Try again]");
  await app.waitFor("text:This picture can't be shown here. Download it to open it.");
  await app.press("role:button[Made by Setall]");
  await app.waitFor("id:files");
  expect(app.layout("id:file-row >> nth=20")!.y).toBe(y);
  answer = { body: PICTURE };
  await app.press("id:file-row >> nth=20 >> role:button");
  await app.waitFor("label:shop 20.png");
  const [shown, room] = [app.layout("label:shop 20.png")!, app.layout("id:picture")!];
  // All of it is there, at its own proportions.
  expect([Math.round(shown.width / shown.height * 100), shown.width <= room.width - 40, app.count("role:button[Download]")]).toEqual([200, true, 1]);
});

test("leads to a saved picture in the file manager, from its own page and from its row", async () => {
  const app = await device(SLIM, () => listing([file("desk shop.png")]), { body: PICTURE });
  await app.press("id:file-row >> role:button");
  await app.waitFor("label:desk shop.png");
  const { y } = app.layout("label:desk shop.png")!;
  await app.press("role:button[Download]");
  await app.press("role:button[Show in Finder desk shop.png]");
  await app.waitFor("text:showed /desk/desk shop.png");
  // The picture stays where it is, and its bytes are here already.
  expect([app.layout("label:desk shop.png")!.y, app.requests().filter(({ url }) => url.includes("/download")).length]).toEqual([y, 1]);
  await app.press("text:Tidy");
  await app.press("role:button[Show in Finder desk shop.png]");
  await app.waitFor("text:The saved file was moved or deleted.");
  await app.press("role:button[Download again desk shop.png]");
  await app.waitFor("text:Saved");
  await app.press("role:button[Back]");
  await app.waitFor("id:file-row >> role:button[Show in Finder desk shop.png]");
});

test("fits the rows into a narrow window and a phone, and pulls a phone's folder again", async () => {
  let now = listing([file("Sales of all shops in the north and the south, week 51 of 2026, final version.xlsx")]);
  let down = false;
  const network = folders({ "team/outputs": () => down ? { status: 503 } : now });
  const wide = await start(COMPUTER, network);
  await made(wide);
  await wide.waitFor("text:2 KB");
  for (const of of [NARROW, PHONE]) {
    const app = await start(of, network);
    await app.waitFor("role:button[Made by Setall]");
    await app.press("role:button[Made by Setall]");
    await app.waitFor("text:2 KB · Dec 20, 2026");
    const [row, name] = [app.layout("id:file-row")!, app.layout("id:file-row >> text:/^Sales/")!];
    expect(name.x + name.width < row.x + row.width - 40).toBe(true);
    if (of === NARROW) continue;
    down = true;
    await app.drag("id:file-row", { y: 260 });
    await app.waitFor("text:Couldn't refresh. Try again in a moment.");
    expect(app.count("id:file-row")).toBe(1);
    down = false;
    now = listing([file("new.csv")]);
    await app.wait(700);
    await app.drag("id:file-row", { y: 260 });
    await app.waitFor("text:new.csv");
  }
});

test("goes into a folder and back out of it with the keyboard alone", async () => {
  const app = await start(COMPUTER, folders({ "team/outputs": listing([dir("2026-12"), file("sales.csv")]), "team/outputs/2026-12": listing([file("shop.png")]) }));
  const press = async (...keys: string[]) => { for (const key of keys) { await app.keyboard.press(key); await app.wait(50); } };
  await app.waitFor("id:folder-row");
  // The last row is the last of the window, whose first control comes after it.
  await press("tab", "shift+tab", "enter");
  await app.waitFor("text:sales.csv");
  // The keyboard is on the way back, and then on the folder that the member comes from.
  await press("enter");
  await app.waitFor("text:Attachments sent to Setall in chat.");
  await press("enter");
  await app.waitFor("text:sales.csv");
  await press("tab", "tab", "enter");
  await app.waitFor("text:shop.png");
  expect(app.texts("id:crumbs")).toEqual(["Team filesMade by Setall2026-12"]);
});

test("speaks Chinese, and names each folder and button for a screen reader", async () => {
  const app = await start(COMPUTER, folders({ "team/outputs": listing([dir("2026-12"), file("销售.csv")]) }), "zh-CN");
  await app.waitFor("text:仅你可见");
  expect(app.texts("id:folder-row")).toEqual(["收到的  inbox在聊天里发给 Setall 的附件。", "做好的  outputs报告、表格等做好的文件。"]);
  await app.press("role:button[做好的]");
  await app.waitFor("id:file-row");
  expect([app.texts("id:crumbs"), app.count("id:crumbs >> role:button[返回]"), app.count("role:button[2026-12]")]).toEqual([["团队文件做好的"], 1, 1]);
});
