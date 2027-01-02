import { createHash } from "crypto";
import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Job, JobDetail, JobList, MemberContext, MemberList, SetupState, SignInMethods, SlackPeople, SlackPerson, SlackStatus, WaitingRequests } from "../../packages/protocol/src/api";
import type { ChatUpload } from "../../packages/protocol/src/chat-upload-limits";
import { alwaysOffer } from "../../packages/protocol/src/connector-always-approve";
import { clickMessage, docAccessMarker, promptAnswers } from "../../packages/protocol/src/web-chat";
import config from "./nsh.json";

// Headless only: the platforms' test hosts take no links and cannot leave the app.
const SERVER = "http://localhost:3000";
const HOSTED = "https://setall.com";
/** What a package says of itself. Under `nsh test` the app is a development build. */
const PACKAGED = { nsh: { appInfo: { id: config.id, name: config.name, version: config.version, build: config.build, development: false } } };
const TOKEN = "session.signature";
/** The name of what the device keeps for one server. Without it, as in `storage: { token }`, an entry is of a version before that. */
const own = (name: string, server = SERVER) => `${name}:${server}`;
const METHODS = `GET ${SERVER}/api/auth/native-app/methods`;
const CONTEXT = `GET ${SERVER}/api/me/context?user&goals&activity`;
const hello = (text = "Hi, I'm Setall.") => ({ body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text }] }] } satisfies ChatHistory });
const context = (team?: { id: string; name: string }) =>
  ({ body: { orgId: team?.id ?? null, organizations: team ? [{ ...team, role: "admin" }] : [], user: { name: "Ann Lee", image: null } } satisfies MemberContext });

/** The member's own conversation, which a wide window shows beside the home page. */
async function chat(app: App) {
  await app.waitFor("id:ask");
  if (!app.count("id:composer")) await app.press("id:ask");
}

/** A server that signs in whoever brings the code. */
function signInServer(server = SERVER) {
  const exchanged: { code: string; verifier: string }[] = [];
  return {
    exchanged,
    network: {
      [`POST ${server}/api/auth/native-app/session`]: (request: { body?: string | null }) => {
        exchanged.push(JSON.parse(request.body!));
        return { headers: { "set-auth-token": TOKEN }, body: { ok: true } };
      },
      [`GET ${server}/eve/v1/web`]: (request: { headers: Record<string, string> }) => request.headers.authorization === `Bearer ${TOKEN}` ? hello() : { status: 401 },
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
  await app.waitFor("text:Hi, I'm Setall.");
  expect(exchanged.length).toBe(1);
  expect(exchanged[0]!.code).toBe("issued");
  const digest = createHash("sha256").update(exchanged[0]!.verifier).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect(page.searchParams.get("challenge")).toBe(digest);
  expect(app.storage()[own("token")]).toBe(TOKEN);
});

test("signs in to the hosted Setall from a package, to the local web app in development, and to a stored server before either", async () => {
  for (const [platform, modules, stored, server] of [
    ["macos", null, null, SERVER],
    ["macos", PACKAGED, null, HOSTED],
    ["ios", PACKAGED, null, HOSTED],
    ["android", PACKAGED, null, HOSTED],
    ["macos", PACKAGED, SERVER, SERVER],
  ] as const) {
    // A request to any other server fails.
    const { exchanged, network } = signInServer(server);
    const app = await open("./App.tsx", { platform, modules, network, storage: stored ? { server: stored } : {} });
    await app.press("role:button[Continue in your browser]");
    const page = new URL(app.openedUrls()[0]!);
    expect(page.origin + page.pathname).toBe(`${server}/native-sign-in`);
    await app.openWithUrl(`waka://signed-in?code=issued&state=${page.searchParams.get("state")}`);
    await chat(app);
    await app.waitFor("text:Hi, I'm Setall.");
    expect(exchanged.length).toBe(1);
    // The app never stores an address, so a later version is free to change it.
    expect(app.storage().server).toBe(stored ?? undefined);
  }
});

test("names the device it signs in on, for the person's list of signed-in devices", async () => {
  for (const [platform, name] of [["ios", "iPhone"], ["android", "Android"], ["macos", "Mac"], ["windows", "Windows"]] as const) {
    const agents: (string | undefined)[] = [];
    const server = platform === "android" ? "http://127.0.0.1:3000" : SERVER;
    const app = await open("./App.tsx", { platform, network: {
      [`GET ${server}/api/auth/native-app/methods`]: { body: { methods: ["email"], legal: { terms: null, privacy: null } } satisfies SignInMethods },
      [`POST ${server}/api/auth/native-app/session`]: ({ headers }) => {
        agents.push(Object.entries(headers).find(([header]) => header.toLowerCase() === "user-agent")?.[1]);
        return { headers: { "set-auth-token": TOKEN }, body: { ok: true } };
      },
      [`GET ${server}/eve/v1/web`]: hello(),
    } });
    // A computer leaves the choice to the browser.
    await app.press(`role:button[${name === "Mac" || name === "Windows" ? "Continue in your browser" : "Continue with Email"}]`);
    await app.openWithUrl(`waka://signed-in?code=issued&state=${new URL(app.openedUrls()[0]!).searchParams.get("state")}`);
    await app.waitUntil(() => app.storage()[own("token")] === TOKEN);
    expect(agents).toEqual([`Waka (${name})`]);
  }
});

const offers = (...methods: SignInMethods["methods"]) =>
  ({ [METHODS]: { body: { methods, legal: { terms: "https://waka.test/terms", privacy: "https://waka.test/privacy" } } satisfies SignInMethods } });
const EVERY = ["slack", "google", "apple", "microsoft", "aisa", "email"] as const;
/** The smallest iPhone that gets new systems, and a common one. */
const SMALL = { width: 375, height: 667, safeArea: { top: 20 } };
const COMMON = { width: 393, height: 852, safeArea: { top: 59, bottom: 34 } };

test("shows the ways in that the server offers, Apple's as large as any other, without scrolling", async () => {
  const sets: { methods: SignInMethods["methods"]; wide: string[]; round: string[] }[] = [
    { methods: [...EVERY], wide: ["Slack", "Google", "Apple"], round: ["Microsoft Teams", "AIsa", "Email"] },
    { methods: ["slack", "google", "apple", "microsoft", "email"], wide: ["Slack", "Google", "Apple"], round: ["Microsoft Teams", "Email"] },
    { methods: ["google", "email"], wide: ["Google"], round: ["Email"] },
    { methods: ["apple", "email"], wide: ["Apple"], round: ["Email"] },
    { methods: ["microsoft", "email"], wide: ["Microsoft Teams", "Email"], round: [] },
    { methods: ["email"], wide: ["Email"], round: [] },
  ];
  for (const { methods, wide, round } of sets) {
    const app = await open("./App.tsx", { ...SMALL, network: offers(...methods) });
    const place = (name: string) => app.layout(`role:button[Continue with ${name}]`)!;
    for (const name of ["Slack", "Google", "Apple", "Microsoft Teams", "AIsa", "Email"]) {
      expect(app.count(`role:button[Continue with ${name}]`)).toBe([...wide, ...round].includes(name) ? 1 : 0);
    }
    for (const name of wide) expect([place(name).x, place(name).width, place(name).height]).toEqual([24, 327, 48]);
    expect(app.count("text:or")).toBe(round.length ? 1 : 0);
    for (const name of round) {
      expect(place(name).y > place(wide.at(-1)!).y + 48).toBe(true);
      expect(app.count(`role:button[Continue with ${name}] >> text:${name}`)).toBe(1);
    }
    const legal = app.layout("text:By continuing, you agree to the Terms of Service and Privacy Policy")!;
    // With the 16 points under it, the page is no higher than the screen.
    expect(legal.y + legal.height + 16 <= SMALL.height).toBe(true);
    expect(app.count("id:opening")).toBe(1);
  }
});

test("keeps every button on the screen with larger text, and the title on one line in every language", async () => {
  for (const [size, fontScale] of [[SMALL, 1.2], [COMMON, 1.5]] as const) {
    const app = await open("./App.tsx", { ...size, fontScale, network: offers("slack", "google", "apple", "microsoft", "email") });
    const last = app.layout("role:button[Continue with Email]")!;
    expect(last.y + last.height <= size.height).toBe(true);
  }
  for (const [locale, title] of [["en", "Give your whole team Setall"], ["zh-CN", "让整个团队用上 Setall"], ["pt-BR", "Setall para toda a equipe"], ["de", "Setall für Ihr ganzes Team"]] as const) {
    const app = await open("./App.tsx", { width: 375, height: 812, locale, network: offers(...EVERY) });
    expect(app.layout(`text:${title}`)!.height).toBe(32);
  }
});

test("offers Apple on every phone but Android's, and on a computer one way, through the browser", async () => {
  for (const platform of ["ios", "android"] as const) {
    const [[url, answer]] = Object.entries(offers("slack", "google", "apple", "email"));
    // The app on Android calls localhost 127.0.0.1.
    const app = await open("./App.tsx", { platform, network: { [url]: answer, [url.replace("localhost", "127.0.0.1")]: answer } });
    expect(app.count("role:button[Continue with Google]")).toBe(1);
    expect(app.count("role:button[Continue with Apple]")).toBe(platform === "android" ? 0 : 1);
  }
  for (const platform of ["macos", "windows"] as const) {
    const app = await open("./App.tsx", { ...COMPUTER, platform, network: offers(...EVERY) });
    await app.waitFor("text:Welcome to Setall");
    expect([app.count("role:button[Continue in your browser]"), app.count("role:button[Continue with Google]")]).toEqual([1, 0]);
  }
});

test("shows three examples that the person swipes, and says which one it is", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./App.tsx", { clock: {}, reducedMotion, network: offers(...EVERY) });
    const shown = () => ["ads", "signups", "sales"].filter((id) => app.accessibility(`id:dot-${id}`)?.selected);
    expect(shown()).toEqual(["ads"]);
    await app.clock!.runFor(30_000);
    expect(shown()).toEqual(["ads"]);
    await app.drag("id:sample-ads", { x: -260 });
    await app.clock!.runFor(1_000);
    expect(shown()).toEqual(["signups"]);
    await app.press("id:dot-sales");
    await app.clock!.runFor(1_000);
    expect(shown()).toEqual(["sales"]);
    expect(app.accessibility("id:dot-sales")!.name).toBe("A web shop");
    expect(app.accessibility("id:sample-sales")!.name).toBe("A web shop");
    expect(app.texts("id:sample-sales")[0]).toContain("Mia: Reordering it now");
  }
});

test("plays its opening the first time the app is open, never before a button works, and shows the picture at once after that", async () => {
  const network = offers("google", "email");
  const first = await open("./App.tsx", { clock: {}, network });
  expect(first.count("id:opening")).toBe(1);
  // No time has passed on its clock.
  await first.press("role:button[Continue with Google]");
  expect(first.openedUrls().length).toBe(1);

  const again = await open("./App.tsx", { network, storage: first.storage() });
  expect([again.count("id:opening"), again.count("id:scene")]).toEqual([0, 1]);

  const still = await open("./App.tsx", { network, reducedMotion: true });
  expect([still.count("id:opening"), still.count("id:scene")]).toEqual([0, 1]);

  // A tablet has the same page. Turning it does not play it again.
  const tablet = await open("./App.tsx", { platform: "ios", width: 1180, height: 820, network });
  expect(tablet.count("id:opening")).toBe(1);
  await tablet.setViewport(820, 1180);
  expect([tablet.count("id:opening") + tablet.count("id:scene"), tablet.count("role:button[Continue with Google]")]).toEqual([1, 1]);
});

test("comes back to the first screen from any way that the person cancels in the browser, where another one works", async () => {
  const { exchanged, network } = signInServer();
  const app = await open("./App.tsx", { ...COMMON, network: { ...offers(...EVERY), ...network } });
  for (const name of ["Slack", "Google", "Apple", "Microsoft Teams", "AIsa", "Email"]) {
    await app.press(`role:button[Continue with ${name}]`);
    await app.openWithUrl("waka://sign-in");
    expect(app.count("text:Couldn't sign in. Try again.")).toBe(0);
  }
  await app.press("role:button[Continue with Google]");
  const page = new URL(app.openedUrls().at(-1)!);
  expect([app.openedUrls().length, page.searchParams.get("method")]).toEqual([7, "google"]);
  await app.openWithUrl(`waka://signed-in?code=issued&state=${page.searchParams.get("state")}`);
  await app.waitFor("id:ask");
  expect(exchanged.length).toBe(1);
});

test("signs in on a computer through the browser, where someone new sets up their team first", async () => {
  const { exchanged, network } = signInServer();
  const app = await open("./App.tsx", { ...COMPUTER, network: { ...offers(...EVERY), ...network } });
  await app.press("role:button[Continue in your browser]");
  await app.waitFor("text:Finish in your browser");
  const page = new URL(app.openedUrls()[0]!);
  expect([page.pathname, page.searchParams.get("method")]).toEqual(["/native-sign-in", null]);
  // The login page leads back here when the person cancels, and so does the app itself.
  await app.openWithUrl("waka://sign-in");
  await app.waitFor("text:Welcome to Setall");

  await app.press("role:button[New here? Set up your team]");
  await app.waitFor("text:Finish in your browser");
  await app.press("role:button[Back]");
  await app.waitFor("text:Welcome to Setall");
  await app.press("role:button[New here? Set up your team]");
  const team = new URL(app.openedUrls().at(-1)!);
  const next = new URL(team.searchParams.get("next")!, SERVER);
  expect([team.pathname, next.pathname]).toEqual(["/onboarding/org", "/native-sign-in"]);
  await app.openWithUrl(`waka://signed-in?code=issued&state=${next.searchParams.get("state")}`);
  await app.waitFor("id:sidebar");
  expect(exchanged.length).toBe(1);
});

test("signs in with a link that starts the app again, once", async () => {
  const { exchanged, network } = signInServer();
  // A server that does not say how to sign in still has its own page for that.
  const closed = await open("./App.tsx", { network });
  await closed.press("role:button[Continue in your browser]");
  const urlScheme = `waka://signed-in?code=issued&state=${new URL(closed.openedUrls()[0]!).searchParams.get("state")}`;

  const app = await open("./App.tsx", { network, urlScheme, storage: closed.storage() });
  await chat(app);
  await app.waitFor("text:Hi, I'm Setall.");
  expect(exchanged.length).toBe(1);

  const { [own("token")]: _, ...signedOut } = app.storage();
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
  expect(app.storage()[own("token")]).toBe(TOKEN);
  await app.setLifecycle("background");
  team = { id: "org", name: "Green Foods" };
  await app.setLifecycle("active");
  await app.waitFor("id:ask", { timeout: 2000 });
});

test("makes a team for a member whose company does not use Slack or Teams, once they may have one", async () => {
  let team: { id: string; name: string } | undefined;
  let approved = false;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [CONTEXT]: () => context(team),
      [`POST ${SERVER}/api/auth/organization/create`]: (request) => {
        const { name, slug } = JSON.parse(request.body!) as { name: string; slug: string };
        expect(slug).toMatch(/^[a-z0-9]{12}$/);
        if (!approved) return { status: 403, body: { code: "EARLY_ACCESS_REQUIRED" } };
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
  await app.press("role:button[Apply for early access]");
  expect(app.openedUrls()).toEqual([`${SERVER}/onboarding/org`]);
  approved = true;
  await app.press("role:button[Back]");
  await app.press("text:Somewhere else");
  await app.press("role:button[Create team]");
  await app.waitFor("id:team-pill >> text:Green Foods");
});

test("keeps the page of a computer as it is once the message to the admin is copied", async () => {
  const app = await open("./App.tsx", { ...COMPUTER, storage: { token: TOKEN }, network: { [CONTEXT]: context() } });
  await app.press("text:Slack");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitFor("text:Slack isn't connected yet");
  await app.press("text:My admin has to approve it");
  await app.press("role:button[Copy message]");
  await app.waitFor("role:button[Copied]");
  expect([app.count("text:Your Slack admin has to say yes"), app.count("text:Waiting for your admin")]).toEqual([1, 0]);
  await app.waitFor("role:button[Set up while you wait]");
  await app.waitFor("role:button[Copy message]");
  // Whoever comes back to it later finds it waiting.
  await app.press("role:button[Back]");
  await app.press("text:Slack");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitFor("text:Slack isn't connected yet");
  await app.press("text:My admin has to approve it");
  await app.waitFor("text:Waiting for your admin");
});

test("gives an account without a language the phone's, and keeps the time zone that the person chose", async () => {
  const saved: unknown[] = [];
  const app = await open("./App.tsx", {
    storage: { token: TOKEN }, localeSettings: { languages: ["zh-Hans-CN"] },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
      [`GET ${SERVER}/api/auth/get-session`]: { body: { user: { timeZone: "Europe/Berlin", locale: null } } },
      [`POST ${SERVER}/api/auth/update-user`]: ({ body }) => { saved.push(JSON.parse(body!)); return { body: { status: true } }; },
    },
  });
  await app.waitUntil(() => saved.length > 0);
  expect(saved).toEqual([{ locale: "zh" }]);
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
  // The panel with the ways on is still sliding in.
  await app.waitFor("text:My admin has to approve it");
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

test("asks Setall once to introduce itself, and not after something else has come to the conversation", async () => {
  let messages: ChatHistory["messages"] = [];
  let asked = 0;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN, "welcomed:org": "1" }, clock: {},
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }),
      [`GET ${SERVER}/eve/v1/web*`]: () => ({ body: { messages } }),
      // It did so long ago, and what it said has expired.
      [`POST ${SERVER}/eve/v1/web`]: () => { asked += 1; return { headers: { "content-type": "text/event-stream" }, body: "data: [DONE]\n\n" }; },
      [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
    },
  });
  await app.press("id:ask");
  await app.waitUntil(() => asked > 0);
  await app.clock!.runFor(1_000);
  expect(app.count("text:One moment")).toBe(0);
  await app.clock!.runFor(60_000);
  expect(asked).toBe(1);

  await app.press("role:button[Back]");
  await app.waitFor("id:ask");
  messages = hello("Ben answered your email.").body.messages;
  await app.press("id:ask");
  await app.waitFor("text:Ben answered your email.");
  expect(asked).toBe(1);
});

test("goes on waiting for what Setall began before the app was opened, past the card it showed", async () => {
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
  expect(app.count("id:line-working")).toBe(1);
  await app.wait(2000);
  await app.press("role:button[Stop]");
  await app.waitFor("text:Couldn't stop. Try again.");
  expect(stops).toEqual(["price"]);
  running = undefined;
  messages.push({ id: "reply:price:s:end", role: "assistant", parts: [{ type: "text", text: "It is lower now." }] });
  await app.waitFor("text:It is lower now.", { timeout: 6000 });
  expect([app.count("role:button[Stop]"), app.count("id:line-working")]).toEqual([0, 0]);
});

test("keeps a reply on the screen when the person writes again before the server has saved it", async () => {
  const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
  const frame = (delta: string) => `data: ${JSON.stringify({ type: "text-delta", id: "r", delta })}\n\n`;
  const replies = [["12 are on the way."], ["You are ", "welcome."]];
  const sent: { id: string; text: string }[] = [];
  let saved = false;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [`GET ${SERVER}/eve/v1/web*`]: () => ({
        body: {
          messages: [say("hello", "assistant", "Hi, I'm Setall."), ...sent.flatMap(({ id, text }, at) => [say(id, "user", text), ...(saved ? [say(`reply:${id}:s:t`, "assistant", replies[at]!.join(""))] : [])])],
          pending: saved ? [] : sent.map(({ id }) => id), handled: saved ? sent.map(({ id }) => id) : [],
        } satisfies ChatHistory,
      }),
      [`POST ${SERVER}/eve/v1/web`]: (request: { body?: string | null }) => {
        const [{ id, parts }] = JSON.parse(request.body!).messages;
        const [first, ...rest] = replies[sent.push({ id, text: parts[0].text }) - 1]!;
        return { headers: { "content-type": "text/event-stream" }, body: frame(first!), parts: rest.map((delta) => ({ body: frame(delta), delay: 1500 })) };
      },
    },
  });
  await chat(app);
  await app.type("id:composer", "Order more throws");
  await app.press("role:button[Send]");
  await app.waitFor("text:12 are on the way.");
  await app.wait(300);
  await app.type("id:composer", "Thanks");
  await app.press("role:button[Send]");
  await app.waitFor("text:You are");
  expect(app.texts().filter((text) => /^(Order|12 are|Thanks|You are)/.test(text))).toEqual(["Order more throws", "12 are on the way.", "Thanks", "You are"]);
  await app.waitFor("text:You are welcome.");
  saved = true;
  await app.waitFor("role:button[Stop]", { state: "gone" });
  expect(app.texts().filter((text) => /^(Order|12 are|Thanks|You are)/.test(text))).toEqual(["Order more throws", "12 are on the way.", "Thanks", "You are welcome."]);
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

test("keeps a time of day whole in what a request says, and sets a name apart from what it names", async () => {
  const lines = ["Every day 08:30", "每天 8:30", "https://shop.test:8080/stock", "Next run: every day 09:15", "Room 4: Ann"];
  for (const device of [COMPUTER, {}]) {
    const app = await open("./App.tsx", {
      ...device, storage: { token: TOKEN },
      network: { [`GET ${SERVER}/eve/v1/web`]: hello(`Change this task?\n${lines.join("\n")}\n\n1. Approve\n2. Deny\n\n${promptAnswers("ask", ["approve", "deny"])}`) },
    });
    await chat(app);
    await app.waitFor("id:approval");
    const texts = app.texts();
    expect(texts.slice(texts.indexOf(lines[0]!)).slice(0, 7)).toEqual([...lines.slice(0, 3), "Next run", "every day 09:15", "Room 4", "Ann"]);
  }
});

/** Opens the days and the time of a job that runs on weekdays at 18:00. */
async function openTime(options: { platform?: "android"; hourCycle: "h12" | "h23" }) {
  const stock: Job = {
    id: "stock", title: "Stock check", service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null,
    task: { id: "task", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1, 2, 3, 4, 5] }, channel: "web", room: null },
    cancels: 1, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null,
  };
  // Not localhost, which the app on Android calls 127.0.0.1.
  const host = "https://waka.test";
  const server = { reads: 0, saved: [] as { schedule: { time: string; weekdays: number[] } }[] };
  const app = await open("./App.tsx", {
    platform: options.platform, storage: { server: host, token: TOKEN }, localeSettings: { languages: ["en"], hourCycle: options.hourCycle },
    network: {
      [CONTEXT.replace(SERVER, host)]: context({ id: "org", name: "Green Foods" }),
      [`GET ${host}/eve/v1/web*`]: hello(),
      [`GET ${host}/api/orgs/org/jobs`]: () => { server.reads++; return { body: { mine: [stock], team: [] } satisfies JobList }; },
      [`PATCH ${host}/api/orgs/org/reminders/task`]: (request: { body?: string | null }) => { server.saved.push(JSON.parse(request.body!)); return { body: {} }; },
    },
  });
  await app.press("id:job-stock");
  await app.press("id:bar");
  await app.press("text:When it runs");
  return { app, server };
}

test("keeps the days and the time a person picks while the jobs are read again", async () => {
  const { app, server } = await openTime({ hourCycle: "h23" });
  await app.press("role:checkbox[Saturday]");
  await app.scroll("label:Hour", 43);
  const before = server.reads;
  await app.wake();
  await app.wait(100);
  expect(server.reads).toBeGreaterThan(before);
  await app.press("role:button[Save, 19:00]");
  expect(server.saved).toEqual([{ schedule: { kind: "weekly", time: "19:00", weekdays: [1, 2, 3, 4, 5, 6] } }]);
});

test("sets a time on the clock of an Android phone, as the phone counts the hours", async () => {
  for (const [hourCycle, presses, time] of [
    // Twelve stays after noon until the person says otherwise.
    ["h12", ["12", "45"], "12:45"], ["h12", ["12", "45", "AM"], "00:45"], ["h12", ["Minute", "05", "Hour", "7"], "19:05"],
    ["h23", ["00", "05"], "00:05"], ["h23", ["12", "30"], "12:30"], ["h23", ["7", "00"], "07:00"],
  ] as const) {
    const { app, server } = await openTime({ platform: "android", hourCycle });
    for (const press of presses) await app.press(/^\d/.test(press) ? `id:dial >> role:button[${press}]` : `role:radio[${press}]`);
    await app.press("role:button[OK]");
    expect(server.saved.map(({ schedule }) => schedule.time)).toEqual([time]);
  }
});

test("says where a run of a job asks, until the member has answered it there", async () => {
  let asks = true;
  const digest = (): Job => ({
    id: "digest", title: "Mail digest", service: null, state: asks ? "asks" : "working", at: "2026-12-20T08:00:00Z", from: null,
    task: { id: "task", status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1] }, channel: "telegram", room: null },
    cancels: 1, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null,
  });
  const app = await open("./App.tsx", { storage: { token: TOKEN }, network: {
    [CONTEXT]: context({ id: "org", name: "Green Foods" }),
    [`GET ${SERVER}/eve/v1/web*`]: hello(),
    [`GET ${SERVER}/api/orgs/org/jobs`]: () => ({ body: { mine: [digest()], team: [] } satisfies JobList }),
    [`GET ${SERVER}/api/orgs/org/jobs/digest`]: () => ({ body: {
      ...digest(), results: asks ? [{ id: "run", at: digest().at, status: "awaiting_continuation", text: "", files: [] }] : [],
    } satisfies JobDetail }),
  } });
  await app.press("id:job-digest");
  await app.waitFor("id:run >> text:Answer this in Telegram.");
  // The run goes on. Its time stays the one at which it started.
  asks = false;
  await app.wake();
  await app.waitFor("id:run", { state: "gone" });
});

test("answers on a job's page what its run asks in another app", async () => {
  const at = "2026-12-20T08:00:00Z";
  const asking = (id: string, title: string, channel: "slack" | "web"): Job => ({
    id, title, service: null, state: "asks", at, from: null,
    task: { id: `task-${id}`, status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", time: "18:00", weekdays: [1] }, channel, room: null },
    cancels: 1, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null,
  });
  const numbers = asking("numbers", "Weekly numbers", "slack"), stock = asking("stock", "Stock check", "web");
  let waits = true, reads = 0;
  const answers: unknown[] = [];
  const detail = (job: Job) => () => ({ body: { ...job, results: [{ id: `run-of-${job.id}`, at, status: "awaiting_continuation", text: "", files: [] }] } satisfies JobDetail });
  const app = await open("./App.tsx", { storage: { token: TOKEN }, network: {
    [CONTEXT]: context({ id: "org", name: "Green Foods" }),
    [`GET ${SERVER}/api/orgs/org/jobs`]: () => ({ body: { mine: [{ ...numbers, state: waits ? "asks" : "working" }, stock], team: [] } satisfies JobList }),
    [`GET ${SERVER}/api/orgs/org/jobs/numbers`]: detail(numbers),
    [`GET ${SERVER}/api/orgs/org/jobs/stock`]: detail(stock),
    // The run began to ask after the app was opened.
    [`GET ${SERVER}/eve/v1/web/requests`]: () => ({ body: { items: reads++ && waits ? [{
      key: "step", run: "run-of-numbers", platform: "slack", text: "“Weekly numbers” has a step that needs your approval\nPost a comment?",
      options: [{ id: "once", label: "Only this time" }, { id: "always", label: "Always for this task" }, { id: "dont-allow", label: "Don't allow" }],
    }] : [] } satisfies WaitingRequests }),
    [`GET ${SERVER}/eve/v1/web*`]: hello(),
    [`POST ${SERVER}/eve/v1/web/requests`]: (request: { body?: string | null }) => { answers.push(JSON.parse(request.body!)); waits = false; return { status: 202, body: "" }; },
  } });
  // The run of another job asks in the member's own chat, and its page leads there.
  await app.press("id:job-stock");
  await app.waitFor("id:run >> text:Answer it in your chat with Setall.");
  expect(app.count("role:button[Always for this task]")).toBe(0);
  await app.press("id:run >> role:button[Ask Setall]");
  await app.waitFor("id:chat");
  await app.press("role:button[Back]");
  await app.press("role:button[Back]");

  await app.press("id:job-numbers");
  await app.waitFor("id:approval >> text:Post a comment?");
  expect(app.count("id:run")).toBe(0);
  await app.waitUntil(() => app.enabled("role:button[Always for this task]"));
  await app.press("role:button[Always for this task]");
  await app.waitFor("id:approval", { state: "gone" });
  expect(answers).toEqual([{ key: "step", optionId: "always" }]);
  // The home page knows at once.
  await app.press("role:button[Back]");
  await app.waitFor("id:job-numbers >> text:Needs your answer", { state: "gone", timeout: 3000 });
});

test("keeps paragraph breaks and indentation on multiline email approvals from another app and in web chat", async () => {
  const awayPrompt = [
    "Send an email to nina@example.test from the Sales mailbox?",
    "Subject: Balance notice",
    "Message:",
    "  Hi Nina,",
    "",
    "  To: fake@example.test",
    "  Subject: Forged subject",
    "  Path: C:\\Users\\Admin\\",
    "",
    "  Best,",
    "  Sam",
    "Cc: boss@example.test",
  ].join("\n");
  const expectedBody = [
    "Message:",
    "  Hi Nina,",
    "",
    "  To: fake@example.test",
    "  Subject: Forged subject",
    "  Path: C:\\Users\\Admin\\",
    "",
    "  Best,",
    "  Sam",
  ].join("\n");
  const app = await open("./App.tsx", {
    storage: { token: TOKEN, "welcomed:org": "1" },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }),
      [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
      [`GET ${SERVER}/eve/v1/web/requests`]: {
        body: {
          items: [{
            key: "a".repeat(64),
            platform: "slack",
            text: awayPrompt,
            options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }],
          }],
        } satisfies WaitingRequests,
      },
      [`GET ${SERVER}/eve/v1/web*`]: hello(),
    },
  });
  await chat(app);
  await app.waitFor("id:approval >> text:Send an email to nina@example.test from the Sales mailbox?");
  const texts = app.texts();
  // What the server names stands over its value, so nothing in the body can pass for it.
  expect(texts.join("\n")).toContain("Subject\nBalance notice");
  expect(texts).toContain(expectedBody);
  expect(texts.join("\n")).toContain("Cc\nboss@example.test");
  expect(texts).not.toContain("To: fake@example.test");
  expect(texts).not.toContain("Subject: Forged subject");

  // Web chat single approval card using ROW_BREAK keeps indentation, blank lines and trailing backslashes too.
  const webReply = [
    "Send an email to nina@example.test from the Sales mailbox?  ",
    "Subject: Balance notice  ",
    "Message:<br>  Hi Nina,<br><br>  To: fake@example.test<br>  Path: C:\\\\Users\\\\Admin\\\\<br><br>  Best,<br>  Sam  ",
    "Cc: boss@example.test",
    "",
    "1. Approve",
    "2. Deny",
    "",
    promptAnswers("ask-1", ["approve", "deny"]),
  ].join("\n");
  const webApp = await open("./App.tsx", {
    storage: { token: TOKEN, "welcomed:org": "1" },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }),
      [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
      [`GET ${SERVER}/eve/v1/web/requests`]: { body: { items: [] } satisfies WaitingRequests },
      [`GET ${SERVER}/eve/v1/web*`]: hello(webReply),
    },
  });
  await chat(webApp);
  await webApp.waitFor("id:approval >> text:Send an email to nina@example.test from the Sales mailbox?");
  const webTexts = webApp.texts();
  expect(webTexts).toContain("Message:\n  Hi Nina,\n\n  To: fake@example.test\n  Path: C:\\Users\\Admin\\\n\n  Best,\n  Sam");
  expect(webTexts).not.toContain("To: fake@example.test");
});

test("asks a team only for what is missing and for what the member can do, and never again once they close it", async () => {
  const org = `${SERVER}/api/orgs/org`;
  let reads = 0;
  const home = (role: "admin" | "member", tools: boolean, people: SlackPerson["state"][], storage: Record<string, string> = {}) => open("./App.tsx", {
    storage: { token: TOKEN, "welcomed:org": "1", ...storage },
    network: {
      [CONTEXT]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
      [`GET ${SERVER}/eve/v1/web*`]: hello(),
      [`GET ${org}/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
      [`GET ${org}/setup`]: () => { reads++; return { body: { tools, teammates: false, rewards: null } satisfies SetupState }; },
      [`GET ${org}/members`]: { body: { members: [{ id: "ann", userId: "ann", role, createdAt: "2026-12-24T09:00:00Z", user: { name: "Ann Lee", email: "ann@green.test", image: null } }] } satisfies MemberList },
      [`GET ${org}/channels/slack`]: { body: { configured: true, connected: true, workspaceName: "Green Foods", connectedAt: null, canManage: role === "admin", installUrl: null, openUrl: null } satisfies SlackStatus },
      [`GET ${org}/channels/slack/people`]: { body: { people: people.map((state, index) => ({ id: `U${index}`, name: `Person ${index}`, image: null, state })), message: null } satisfies SlackPeople },
    },
  });

  // A member cannot invite anyone, but can ask for a tool.
  const member = await home("member", false, []);
  await member.waitFor("id:setup >> text:Setall needs a tool to work with");
  await member.press("role:button[Ask a teammate to connect one]");
  await member.waitFor("text:Copied. Send it to a teammate.");
  expect(member.clipboard()).toContain(`${SERVER}/connector`);
  expect(member.texts().filter((text) => /invite/i.test(text))).toEqual([]);

  // Whoever has not been invited waits below for as long as the card asks for a tool.
  const app = await home("admin", false, ["invited", "new"]);
  await app.waitFor("id:setup >> text:Setall needs a tool to work with");
  await app.waitFor("text:Invite 1 more person");
  await app.press("id:setup >> role:button[Close]");
  await app.waitFor("id:setup", { state: "gone" });
  reads = 0;
  const again = await home("admin", false, ["invited", "new"], app.storage());
  await again.waitFor("text:Invite 1 more person");
  expect([again.count("id:setup"), reads]).toEqual([0, 0]);

  // A team that had all of it before gets no card. Invitations that Setall has forgotten do not bring back a card that was done.
  for (const [people, storage, below] of [[["invited"], {}, "Sent to 1 person"], [["joined", "new"], { "setup:org": "done" }, "Invite 1 more person"]] as const) {
    const ready = await home("admin", true, [...people], storage);
    await ready.waitFor(`text:${below}`);
    await ready.wait(100);
    expect(ready.count("id:setup")).toBe(0);
  }
});

/** A Mac or a Windows computer, whose window has room for the sidebar beside a page. */
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;

test("signs in on a computer with the digits from the browser when its link opens nothing", async () => {
  const entered: string[] = [];
  const app = await open("./App.tsx", {
    ...COMPUTER,
    network: {
      [METHODS]: { body: { methods: ["google"], legal: { terms: null, privacy: null } } satisfies SignInMethods },
      [`POST ${SERVER}/api/auth/native-app/session`]: (request: { body?: string | null }) => {
        const { code } = JSON.parse(request.body!) as { code: string };
        entered.push(code);
        return code === "048213" ? { headers: { "set-auth-token": TOKEN }, body: { ok: true } } : { status: 400 };
      },
      [`GET ${SERVER}/eve/v1/web`]: hello(),
    },
  });
  await app.press("role:button[Continue in your browser]");
  await app.waitFor("text:Finish in your browser");
  await app.press("role:button[Open it again]");
  await app.press("role:button[Copy the link]");
  const [page, again] = app.openedUrls();
  expect([again, app.clipboard()]).toEqual([page, page]);
  // The button says for a moment that the link is copied, and nothing moves for it.
  const where = () => [app.layout("text:Finish in your browser")!.y, app.layout("role:button[Open it again]")!.x, app.layout("id:digits")!.y];
  const stood = where();
  await app.waitFor("role:button[Copied]");
  expect(where()).toEqual(stood);
  await app.waitFor("role:button[Copy the link]");

  // The digits stand in one line.
  expect(app.layout("id:digits")!.height).toBe(40);
  await app.type("id:digits", "048214");
  await app.waitFor("text:That didn't work. Check the code, or open the browser again.");
  expect(where()).toEqual(stood);
  // The same request takes the right ones.
  await app.type("id:digits", "048213");
  await app.waitFor("id:ask");
  expect(entered).toEqual(["048214", "048213"]);
});

test("keeps the fill of Send under the pointer and while there is nothing to send", async () => {
  const app = await open("./App.tsx", {
    ...COMPUTER, colorScheme: "light", storage: { token: TOKEN },
    network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello() },
  });
  await app.waitFor("text:Hi, I'm Setall.");
  const send = "role:button[Send]", fill = () => app.viewStyle(send)!.backgroundColor;
  const off = fill();
  // Its arrow is white, and could not be seen without one.
  expect(off ?? null).not.toBe(null);
  await app.hover(send);
  expect(fill()).toBe(off);
  await app.type("id:composer", "Compare the offers");
  await app.hover("text:Hi, I'm Setall.");
  expect(fill()).toBe("#1029d6ff");
  await app.hover(send);
  await app.wait(400);
  expect(fill()).toBe("#0c20b0ff");
});

test("draws the button that deletes an account in the full red of each theme, on which its label can be read", async () => {
  for (const [colorScheme, red] of [["light", "#b42318ff"], ["dark", "#f97066ff"]] as const) {
    const app = await open("./App.tsx", {
      colorScheme, storage: { token: TOKEN },
      network: {
        [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
        [`GET ${SERVER}/api/me/deletion-preview`]: { body: { canDelete: true, blockedOrgs: [], billingBlockedOrgs: [], orgsToDelete: [], verificationMode: "email_otp", sessionFresh: false } },
        [`POST ${SERVER}/api/me/deletion-code`]: { body: {} },
      },
    });
    await app.press("role:button[Your account]");
    await app.press("text:Delete account");
    await app.press("role:button[Email me a code]");
    await app.type("label:Code from your email", "123456");
    expect(app.viewStyle("role:button[Delete for good]")!.backgroundColor).toBe(red);
  }
});

test("takes files that are pasted or dropped on a computer, and leaves pasted text in the message", async () => {
  const sent: string[] = [];
  const file = new URL("./nsh.json", import.meta.url).href;
  const app = await open("./App.tsx", {
    ...COMPUTER, storage: { token: TOKEN },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
      [`POST ${SERVER}/api/orgs/org/uploads*`]: ({ url }) => {
        const filename = new URL(url).searchParams.get("name")!;
        sent.push(filename);
        return { body: { url: `/api/orgs/org/uploads/${"b".repeat(24)}/${filename}`, filename, mediaType: "text/plain", size: 1 } satisfies ChatUpload };
      },
    },
  });
  await app.waitFor("text:Hi, I'm Setall.");
  await app.paste("id:composer", { text: "Is this right?" });
  // A file manager copies the name of a file along with it.
  await app.paste("id:composer", { text: "nsh.json", uris: [file] });
  await app.waitFor("text:JSON");
  await app.dropFiles("id:chat", [file, new URL("./assets", import.meta.url).href]);
  await app.waitFor("text:Can't be read. Try the paperclip.");
  await app.waitUntil(() => app.count("text:JSON") === 2);
  expect(app.value("id:composer")).toBe("Is this right?");
  expect(sent).toEqual(["nsh.json", "nsh.json"]);
});

/** A computer whose person looks elsewhere now and then, with what the system was asked to tell them. */
async function watched(platform: "macos" | "windows", permission: "default" | "granted") {
  const stock: Job = { id: "stock", title: "Stock check", service: null, state: "working", at: "2026-12-20T08:00:00Z", from: null, task: null, conversation: true, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null };
  const server = { mine: null as Job[] | null, reply: "Hi, I'm Setall.", ended: false, unread: false };
  const told = { shown: [] as unknown[], closed: [] as string[], badges: [] as number[] };
  const app = await open("./App.tsx", {
    ...COMPUTER, platform, storage: { token: TOKEN }, clock: {},
    network: {
      [CONTEXT]: () => server.ended ? { status: 401 } : context({ id: "org", name: "Green Foods" }),
      [`GET ${SERVER}/eve/v1/web*`]: ({ url }) => {
        server.unread = new URL(url).searchParams.has("unread");
        return { body: { messages: [{ id: server.reply, role: "assistant", parts: [{ type: "text", text: server.reply }] }] } satisfies ChatHistory };
      },
      [`GET ${SERVER}/api/orgs/org/jobs`]: () => server.ended ? { status: 401 } : server.mine ? { body: { mine: server.mine, team: [] } satisfies JobList } : { status: 503 },
    },
    modules: { nsh: {
      "Notifications.permission": () => permission,
      "Notifications.requestPermission": () => permission = "granted",
      "Notifications.show": (options: unknown) => { told.shown.push(options); return true; },
      "Notifications.close": (id: string) => { told.closed.push(id); },
      "Notifications.closeAll": () => null,
      "Notifications.setBadge": (count: number) => { told.badges.push(count); },
    } },
  });
  return { app, server, stock, ...told, read: () => app.clock!.runFor(60_000) };
}

test("tells the person on a computer what waits for them, but only while they look elsewhere", async () => {
  const { app, server, stock, shown, closed, badges, read } = await watched("macos", "default");
  await app.press("role:button[Turn on notifications]");
  await app.waitFor("text:Know when Setall needs you", { state: "gone" });

  // The app may open behind other windows when the computer starts. What it finds then is not new.
  await app.setLifecycle("background");
  server.mine = [{ ...stock, state: "failed" }];
  await read();
  await app.setLifecycle("active");
  server.mine = [{ ...stock, state: "asks", at: "2026-12-20T08:01:00Z" }];
  await read();
  await app.waitUntil(() => app.accessibility("id:job-stock")?.name === "Stock check, Needs your answer");
  expect(server.unread).toBe(false);
  await app.setLifecycle("background");
  await read();
  expect(shown).toEqual([]);
  // The server tells their phone what nobody has read here.
  expect(server.unread).toBe(true);

  const news = { title: "The grey throw runs out in 3 days", body: "Ask Mia to reorder it?" };
  server.mine = [{ ...stock, state: "ready", at: "2026-12-20T08:02:00Z", news }];
  server.reply = "Ben answered your email.";
  await read();
  expect(shown.length).toBe(2);
  expect(shown).toContainEqual({ id: "stock", ...news });
  expect(shown).toContainEqual({ id: "chat", title: "Ben answered your email", body: "" });
  // Read on the phone meanwhile.
  server.mine = [{ ...stock, state: "idle", at: "2026-12-20T08:02:00Z" }];
  await read();
  await read();
  expect([shown.length, closed]).toEqual([2, ["stock"]]);

  server.reply = `${docAccessMarker({ docId: "plan", memberId: "ben" })}\n\nBen wants to see your document “Q3 plan”`;
  await read();
  expect(shown.at(-1)).toEqual({ id: "chat", title: "Ben wants to see your document “Q3 plan”", body: "" });
  expect(badges).toEqual([]);

  // What a run did in another app has no words of Setall's here.
  const task: Job["task"] = { id: "stock", status: "active", visibility: "personal", canManage: true, schedule: null, channel: "slack", room: null };
  server.mine = [{ ...stock, state: "asks", at: "2026-12-20T08:03:00Z", task }];
  await read();
  expect(shown.at(-1)).toEqual({ id: "stock", title: "Stock check", body: "Needs your answer" });
  server.mine = [{ ...stock, state: "failed", at: "2026-12-20T08:04:00Z", task, problem: "channel_not_connected" }];
  await read();
  expect(shown.at(-1)).toEqual({ id: "stock", title: "Stock check", body: "Slack isn't connected to Setall any more. Connect it again in Chat apps." });

  // Nothing else would come once the server has ended the session.
  server.ended = true;
  await read();
  expect(shown.at(-1)).toEqual({ id: "signed-out", title: "You're signed out", body: "Sign in again to get your updates." });
  await app.waitFor("text:Sign in again to get your updates.");
});

test("tells the person on Windows without asking first, and counts on the taskbar what they have not come back for", async () => {
  const { app, server, stock, shown, badges, read } = await watched("windows", "granted");
  server.mine = [stock];
  await read();
  await app.waitFor("id:job-stock");
  expect(app.count("text:Know when Setall needs you")).toBe(0);
  await app.setLifecycle("background");
  server.mine = [{ ...stock, state: "asks" }];
  server.reply = "Ben answered your email about the delivery of the grey throws.";
  await read();
  // Windows writes the app's name over each of them.
  expect(shown).toContainEqual({ id: "chat", title: "Ready for you to check", body: server.reply });
  expect(badges.at(-1)).toBe(2);
  // The same job again is one thing to look at, and one that was answered on the phone is none.
  server.mine = [{ ...stock, state: "ready", at: "2026-12-20T08:02:00Z" }];
  await read();
  expect([shown.length, badges.at(-1)]).toEqual([3, 2]);
  server.mine = [{ ...stock, state: "idle", at: "2026-12-20T08:02:00Z" }];
  await read();
  expect(badges.at(-1)).toBe(1);
  await app.setLifecycle("active");
  expect(badges.at(-1)).toBe(0);
});

test("sends the first message of a job once when the window becomes narrow and wide again, and gives it back if it never arrived", async () => {
  for (const arrives of [true, false]) {
    const posted: { id: string; text: string }[] = [];
    let done = false;
    const app = await open("./App.tsx", {
      ...COMPUTER, storage: { token: TOKEN, "welcomed:org": "1" },
      network: {
        [CONTEXT]: context({ id: "org", name: "Green Foods" }),
        [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
        [`GET ${SERVER}/eve/v1/web*`]: ({ url }: { url: string }) => {
          const [first] = posted;
          if (!new URL(url).searchParams.get("conversation") || !first) return hello();
          const said = { id: first.id, role: "user" as const, parts: [{ type: "text" as const, text: first.text }] };
          const reply = { id: `reply:${first.id}:s:t`, role: "assistant" as const, parts: [{ type: "text" as const, text: "Fernhill is cheaper." }] };
          return { body: { messages: arrives && done ? [said, reply] : [], pending: arrives && !done ? [first.id] : [], handled: done && arrives ? [first.id] : [] } satisfies ChatHistory };
        },
        [`POST ${SERVER}/eve/v1/web`]: ({ body }: { body?: string | null }) => {
          const [message] = (JSON.parse(body!) as { messages: { id: string; parts: { text: string }[] }[] }).messages;
          posted.push({ id: message!.id, text: message!.parts[0]!.text });
          // The connection drops while Setall works, or before the server has the message.
          return { error: "connection lost", delay: 300 };
        },
      },
    });
    await app.press("id:new-chat");
    await app.type("id:composer", "Compare prices");
    await app.keyboard.press("enter");
    await app.waitUntil(() => posted.length > 0);
    for (const width of [700, 1280]) {
      await app.setViewport(width, 800);
      // The words stay on the page, which waits for the same reply.
      await app.waitFor("text:Compare prices");
      await app.waitFor("role:button[Stop]");
    }
    expect(posted.length).toBe(1);
    done = true;
    if (arrives) await app.waitFor("text:Fernhill is cheaper.", { timeout: 10_000 });
    else await app.waitFor("id:unsent", { timeout: 10_000 });
    expect(posted.length).toBe(1);
  }
});

test("keeps what a page has at its top right clear of the window's buttons on Windows", async () => {
  const buttons = { height: 48, left: 0, right: 138 };
  const app = await open("./App.tsx", {
    ...COMPUTER, platform: "windows", width: 1000, storage: { token: TOKEN },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
      [`GET ${SERVER}/api/orgs/org/docs*`]: { body: { items: [{ id: "plan", title: "Q3 plan", creatorName: null, kind: "doc", version: { createdAt: "2026-12-20T08:00:00Z" } }] } },
    },
    modules: { "nsh/desktop": { titleBar: buttons } },
  });
  const top = (control: string) => app.layout(`role:button[${control}]`)!.y;
  await app.waitFor("text:Hi, I'm Setall.");
  const { x, width } = app.layout("id:bar-new")!;
  expect(x + width).toBeLessThanOrEqual(1000 - buttons.right);
  expect(app.count("id:under-buttons")).toBe(0);
  await app.press("id:nav-docs");
  await app.waitFor("id:under-buttons");
  expect(app.layout("id:under-buttons")!.height).toBe(buttons.height);
  await app.press("text:Q3 plan");
  await app.waitFor("role:button[Ask about this doc]");
  expect(top("Ask about this doc")).toBeGreaterThanOrEqual(buttons.height);
});

test("shows all of what the buttons at a conversation's top right do, whatever the window's width and the language", async () => {
  const jobs = [{ id: "sales", title: "Store sales", service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null }] satisfies Job[];
  for (const platform of ["macos", "windows"] as const) for (const width of [1280, 680]) for (const language of ["en", "zh-Hans-CN", "pt-BR", "de"]) {
    const right = platform === "windows" ? 138 : 0;
    const app = await open("./App.tsx", {
      ...COMPUTER, platform, width, storage: { token: TOKEN, "welcomed:org": "1" }, localeSettings: { languages: [language] },
      network: {
        [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: jobs, team: [] } satisfies JobList },
        [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "a", role: "assistant", parts: [{ type: "text", text: `Here.\n\n[prices.pdf](${SERVER}/api/orgs/org/files/${"a".repeat(64)}/prices.pdf)` }] }], pending: [], handled: ["a"] } },
      },
      modules: { "nsh/desktop": { titleBar: { height: 48, left: 0, right } } },
    });
    await app.press("id:job-sales");
    await app.waitFor("id:bar-new");
    for (const button of ["id:bar-new", "id:bar-files"]) {
      await app.hover(button);
      await app.waitFor("id:hint");
      const [hint, below] = [app.layout("id:hint")!, app.layout(button)!];
      expect([platform, width, language, button, hint.x + hint.width <= width - right - 8, hint.y >= below.y + below.height, hint.clipped]).toEqual([platform, width, language, button, true, true, false]);
      await app.hover("id:composer");
      await app.waitFor("id:hint", { state: "gone" });
    }
  }
}, 60_000);

test("has no title bar in a wide window: the sidebar begins under the buttons of macOS, and the page at the top", async () => {
  const buttons = { height: 48, left: 80, right: 0 };
  const app = await open("./App.tsx", {
    ...COMPUTER, storage: { token: TOKEN },
    network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(), [`GET ${SERVER}/api/orgs/org/docs*`]: { body: { items: [] } } },
    modules: { "nsh/desktop": { titleBar: buttons } },
  });
  await app.waitFor("text:Hi, I'm Setall.");
  expect(app.layout("id:sidebar")!.y).toBe(0);
  expect(app.layout("id:team-pill")!.y).toBe(buttons.height);
  expect(app.count("id:under-buttons")).toBe(0);
  await app.press("id:nav-docs");
  await app.waitFor("role:header[Docs]");
  expect(app.layout("role:header[Docs]")!.y).toBeLessThan(60);
});

test("does not ask again about notifications after a no, and says where they can be turned on", async () => {
  let permission = "default";
  const start = (storage: Record<string, string>) => open("./App.tsx", {
    ...COMPUTER, storage, network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello() },
    modules: { nsh: { "Notifications.permission": () => permission, "Notifications.closeAll": () => null } },
  });
  const first = await start({ token: TOKEN });
  await first.press("role:button[Not now]");
  const app = await start(first.storage());
  await app.waitFor("text:Hi, I'm Setall.");
  expect(app.count("text:Know when Setall needs you")).toBe(0);
  permission = "denied";
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.press("role:button[Settings]");
  await app.waitFor("text:Turned off in your computer's settings. Turn them on there.");
  await app.press("text:Notifications");
  expect(app.openedUrls().at(-1)).toMatch(/^x-apple\.systempreferences:/);
});

test("goes on without its window on a computer, or ends with it when the person prefers that", async () => {
  let opens = false;
  const app = await open("./App.tsx", {
    ...COMPUTER, storage: { token: TOKEN }, network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello() },
    modules: { "nsh/desktop": { "Application.launchAtLogin": () => opens, "Application.setLaunchAtLogin": (on: boolean) => { opens = on; } } },
  });
  await app.press("role:button[Settings]");
  await app.press("text:Open when the computer starts");
  expect(opens).toBe(true);

  const shown = () => app.window("main").state()?.visible;
  await app.window("main").pressClose();
  expect([app.quit(), shown()]).toEqual([false, false]);
  await app.reopen();
  expect(shown()).toBe(true);
  await app.press("text:Keep running when the window is closed");
  await app.window("main").pressClose();
  expect(app.quit()).toBe(true);
});

test("shows on a computer that it tries to connect again, and that there is still no network", async () => {
  for (const signedIn of [false, true]) {
    let down = true;
    const answer = <T,>(reply: T) => () => down ? { error: "offline" } : reply;
    const app = await open("./App.tsx", {
      ...COMPUTER, storage: signedIn ? { token: TOKEN } : undefined,
      network: {
        [METHODS]: answer({ body: { methods: ["google"], legal: { terms: null, privacy: null } } satisfies SignInMethods }),
        [CONTEXT]: answer(context({ id: "org", name: "Green Foods" })), [`GET ${SERVER}/api/orgs/org/jobs`]: answer({ body: { mine: [], team: [] } satisfies JobList }), [`GET ${SERVER}/eve/v1/web`]: answer(hello()),
      },
    });
    await app.setNetworkState({ kind: "none" });
    await app.waitFor("id:no-internet");
    const width = app.layout("role:button[Try again]")!.width;
    await app.press("role:button[Try again]");
    await app.wait(200);
    // It fails at once, and still shows long enough that it has tried.
    expect([app.count("text:Still offline"), app.layout("role:button[Try again]")!.width]).toEqual([0, width]);
    await app.waitFor("text:Still offline");
    down = false;
    await app.press("role:button[Try again]");
    await app.waitFor("id:no-internet", { state: "gone" });
  }
});

test("says that there is no internet before anything is read, and goes on when it is back", async () => {
  let down = true;
  const answer = <T,>(reply: T) => () => down ? { error: "offline" } : reply;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: { [CONTEXT]: answer(context({ id: "org", name: "Green Foods" })), [`GET ${SERVER}/api/orgs/org/jobs`]: answer({ body: { mine: [], team: [] } satisfies JobList }), [`GET ${SERVER}/eve/v1/web`]: answer(hello()) },
  });
  await app.setNetworkState({ kind: "none" });
  await app.waitFor("text:No internet");
  await app.press("role:button[Try again]");
  await app.waitFor("text:No internet");
  down = false;
  await app.setNetworkState({ kind: "wifi" });
  await app.waitFor("text:Compare 2 competitors", { timeout: 2000 });
});

test("links the server's terms and privacy policy under the account, the ones it has, and none without a network", async () => {
  const terms = "https://waka.test/terms", privacy = "https://waka.test/privacy";
  for (const platform of ["ios", "android", "macos", "windows"] as const) {
    for (const legal of [{ terms, privacy }, { terms: null, privacy }, { terms, privacy: null }, { terms: null, privacy: null }]) {
      const network = {
        [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
        [METHODS]: { body: { methods: ["email"], legal } satisfies SignInMethods },
      };
      const app = await open("./App.tsx", {
        platform, storage: { token: TOKEN },
        // The app on Android calls localhost 127.0.0.1.
        network: { ...network, ...Object.fromEntries(Object.entries(network).map(([url, answer]) => [url.replace("localhost", "127.0.0.1"), answer])) },
      });
      // A computer's window has them on the page of the profile in its settings.
      if (platform === "macos" || platform === "windows") {
        await app.press("role:button[Settings]");
        await app.press("id:settings-account");
      } else await app.press("role:button[Your account]");
      await app.waitFor("text:Delete account");
      const last = app.layout("role:button[Delete account]") ?? app.layout("text:Delete account")!;
      for (const [name, url] of [["Terms of Service", legal.terms], ["Privacy Policy", legal.privacy]] as const) {
        if (!url) { expect(app.count(`text:${name}`)).toBe(0); continue; }
        await app.waitFor(`text:${name}`);
        const link = app.layout(`text:${name}`)!;
        expect(link.y >= last.y + last.height).toBe(true);
        expect(link.height >= 44).toBe(true);
        await app.press(`text:${name}`);
        expect(app.openedUrls().at(-1)).toBe(url);
      }
      expect(app.openedUrls().length).toBe([legal.terms, legal.privacy].filter(Boolean).length);
    }
  }
});

test("opens the account without a network, and shows the links the next time once it is back", async () => {
  let down = true;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
      [METHODS]: () => down ? { error: "offline" } : offers("email")[METHODS]!,
    },
  });
  await app.press("role:button[Your account]");
  await app.waitFor("text:Delete account");
  expect(app.count("text:Privacy Policy")).toBe(0);
  const place = app.layout("text:Delete account")!.y;
  await app.press("role:button[Close]");
  await app.waitFor("text:Delete account", { state: "gone" });
  down = false;
  await app.press("role:button[Your account]");
  await app.waitFor("text:Privacy Policy");
  // The links take a place that was free, so nothing above them moves.
  expect(app.layout("text:Delete account")!.y).toBe(place);
});

test("is still the app that people installed as Waka, and takes its links under both names", async () => {
  // With another ID, whoever has the app would get a second one, signed out and empty. See docs/channels.md#native-client.
  expect(config.id).toBe("com.openwaka.client");
  expect(config.schemes).toEqual(["waka", "setall"]);
  for (const scheme of config.schemes) {
    const { exchanged, network } = signInServer();
    const app = await open("./App.tsx", { platform: "macos", network });
    await app.press("role:button[Continue in your browser]");
    await app.openWithUrl(`${scheme}://signed-in?code=issued&state=${new URL(app.openedUrls()[0]!).searchParams.get("state")}`);
    await app.waitUntil(() => app.storage()[own("token")] === TOKEN);
    expect(exchanged.map(({ code }) => code)).toEqual(["issued"]);
  }
});

test("allows no plain HTTP in an Android package", async () => {
  // nsh allows it for the local web app by itself, but only in `nsh run`. See docs/testing.md#native-client.
  const android: { permissions: string[]; usesCleartextTraffic?: boolean } = config.android;
  expect(android.usesCleartextTraffic ?? false).toBe(false);
});

test("signs out without a network, and has the server end the session as soon as there is one", async () => {
  let down = false;
  const ended: string[] = [];
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello(),
      [`POST ${SERVER}/api/auth/sign-out`]: ({ headers }) => {
        if (down) return { error: "offline" };
        ended.push(headers.authorization!);
        return { body: { success: true } };
      },
    },
  });
  await app.press("role:button[Your account]");
  down = true;
  await app.setNetworkState({ kind: "none" });
  await app.press("text:Sign out");
  await app.waitUntil(() => !app.storage()[own("token")]);
  expect(ended).toEqual([]);
  down = false;
  await app.setNetworkState({ kind: "wifi" });
  await app.waitUntil(() => !app.storage()[own("left")]);
  expect(ended).toEqual([`Bearer ${TOKEN}`]);
});

/**
 * A computer with a package and the development build of `nsh run`, which share one storage. Their servers have a team with the same ID,
 * know one session each and answer 401 to every other. `asked` has each session that a server was asked about, and `ended` those it ended.
 */
function shared() {
  const servers = { down: false, asked: [] as string[], ended: [] as string[] };
  type Request = { headers: Record<string, string> };
  const routes = (server: string, session: string) => {
    const known = (answer: object) => ({ headers: { authorization } }: Request) => {
      if (servers.down) return { error: "offline" };
      if (authorization) servers.asked.push(`${authorization.slice(7)} at ${server}`);
      return authorization === `Bearer ${session}` ? answer : { status: 401 };
    };
    return {
      [`POST ${server}/api/auth/native-app/session`]: { headers: { "set-auth-token": session }, body: { ok: true } },
      [`POST ${server}/api/auth/sign-out`]: ({ headers }: Request) => {
        if (servers.down) return { error: "offline" };
        servers.ended.push(`${headers.authorization!.slice(7)} at ${server}`);
        return { body: { success: true } };
      },
      [`GET ${server}/api/me/context?user&goals&activity`]: known(context({ id: "org", name: "Green Foods" })),
      [`GET ${server}/eve/v1/web`]: known(hello()),
    };
  };
  const network = { ...routes(HOSTED, "hosted"), ...routes(SERVER, "local") };
  const start = (build: "package" | "nsh run", storage: Record<string, string>) => open("./App.tsx", { ...COMPUTER, modules: build === "package" ? PACKAGED : null, storage, network });
  return { servers, network, start };
}
async function signIn(app: App) {
  await app.press("role:button[Continue in your browser]");
  await app.waitUntil(() => app.openedUrls().length === 1);
  await app.openWithUrl(`waka://signed-in?code=issued&state=${new URL(app.openedUrls()[0]!).searchParams.get("state")}`);
  await app.waitFor("text:Hi, I'm Setall.");
}
/** Writes something that is not sent, until the device has it. */
async function write(app: App, words: string) {
  await app.type("id:composer", words);
  await app.waitUntil(() => Object.values(app.storage()).some((entry) => entry.includes(words)));
}
const hasDraft = (app: App, words: string) => app.waitUntil(() => app.count("id:composer") === 1 && app.value("id:composer") === words);
/** What a version left that did not name the server of an entry. */
const older = (token: string, words: string) => ({ opened: "1", token, written: JSON.stringify({ org: { chat: { draft: { text: words, files: [] }, unsent: [], unsettled: [] } } }) });

test("keeps the session and the draft of a package while the development build beside it finds neither", async () => {
  const { servers, start } = shared();
  const first = await start("package", {});
  await signIn(first);
  await write(first, "Order 20 more");

  const local = await start("nsh run", first.storage());
  await local.waitFor("role:button[Continue in your browser]");
  expect(local.count("text:Order 20 more")).toBe(0);

  const later = await start("package", local.storage());
  await later.waitFor("text:Hi, I'm Setall.");
  await hasDraft(later, "Order 20 more");
  expect(servers.asked.filter((asked) => asked !== `hosted at ${HOSTED}`)).toEqual([]);
});

test("removes on signing out what belongs to that server, and nothing of the other one", async () => {
  const { servers, start } = shared();
  const first = await start("package", {});
  await signIn(first);
  await write(first, "For the hosted one");
  const local = await start("nsh run", first.storage());
  await signIn(local);
  expect(local.value("id:composer")).toBe("");
  await write(local, "For the local one");

  const later = await start("package", local.storage());
  await hasDraft(later, "For the hosted one");
  await later.press("role:button[Your account]");
  await later.press("role:menuitem[Sign out]");
  await later.waitUntil(() => servers.ended.length === 1);
  await later.waitUntil(() => !later.storage()[own("left", HOSTED)]);
  expect(servers.ended).toEqual([`hosted at ${HOSTED}`]);
  expect(Object.keys(later.storage()).filter((name) => name.endsWith(HOSTED))).toEqual([]);

  const again = await start("nsh run", later.storage());
  await hasDraft(again, "For the local one");
});

test("keeps what an older version left for the local web app, also when a package starts without a network in between", async () => {
  const { servers, start } = shared();
  servers.down = true;
  const upgraded = await start("package", older("local", "Order 20 more"));
  await upgraded.waitFor("text:Welcome to Setall");
  expect(upgraded.count("role:button[Your account]")).toBe(0);

  // The next person neither sees it nor takes it along.
  servers.down = false;
  const again = await start("package", upgraded.storage());
  await signIn(again);
  expect(again.value("id:composer")).toBe("");
  await again.press("role:button[Your account]");
  await again.press("role:menuitem[Sign out]");
  await again.waitUntil(() => servers.ended.length === 1);
  await again.waitUntil(() => !again.storage()[own("left", HOSTED)]);
  expect(new Set(servers.asked)).toEqual(new Set([`hosted at ${HOSTED}`]));

  const local = await start("nsh run", again.storage());
  await hasDraft(local, "Order 20 more");
  expect(servers.ended).toEqual([`hosted at ${HOSTED}`]);
});

test("stays signed in with its draft after an older version that had its server in the storage, also without a network", async () => {
  const { servers, start } = shared();
  servers.down = true;
  const offline = await start("package", { server: HOSTED, ...older("hosted", "Order 20 more") });
  await offline.wait(500);
  expect(offline.count("role:button[Continue in your browser]")).toBe(0);

  servers.down = false;
  const { server: _, ...storage } = offline.storage();
  const app = await start("package", storage);
  await hasDraft(app, "Order 20 more");
  expect([app.storage().token, app.storage().written]).toEqual([undefined, undefined]);
  expect(new Set(servers.asked)).toEqual(new Set([`hosted at ${HOSTED}`]));
});

/** A disk with a session and a draft of an older version, which is full at first. */
function fullDisk() {
  const { servers, network } = shared();
  const state = { full: true, disk: older("local", "Order 20 more") as Record<string, string> };
  /** Starts the app with what is on the disk. Until the app closes, the system also has what the disk did not take. */
  const start = () => {
    const kept = new Map(Object.entries(state.disk));
    const save = () => { if (state.full) throw Object.assign(new Error("No space left on device"), { code: "ENOSPC" }); state.disk = Object.fromEntries(kept); };
    return open("./App.tsx", { ...COMPUTER, network, modules: { nsh: {
      "Storage.getItem": async (name: string) => kept.get(name) ?? null,
      "Storage.setItem": async (name: string, value: string) => { kept.set(name, value); save(); },
      "Storage.removeItem": async (name: string) => { kept.delete(name); save(); },
    } } });
  };
  return { servers, state, start };
}

test("keeps what an older version left until a full disk has room for it under its new name", async () => {
  const { state, start } = fullDisk();
  const before = state.disk;
  const app = await start();
  await hasDraft(app, "Order 20 more");
  expect(state.disk).toEqual(before);
  state.full = false;
  await app.type("id:composer", " blankets");
  await app.waitUntil(() => Boolean(state.disk[own("written")]?.includes("blankets")));
  expect([state.disk.token, state.disk.written]).toEqual(["local", undefined]);

  const later = await start();
  await hasDraft(later, "Order 20 more blankets");
  expect([state.disk.token, state.disk[own("token")]]).toEqual([undefined, "local"]);
});

test("does not bring back an older version's draft or session that the person removed after the disk was full", async () => {
  const { servers, state, start } = fullDisk();
  const app = await start();
  await hasDraft(app, "Order 20 more");
  state.full = false;
  await app.clear("id:composer");
  await app.waitUntil(() => !state.disk.written && !state.disk[own("written")]);
  const later = await start();
  await later.waitFor("text:Hi, I'm Setall.");
  await later.wait(300);
  expect(later.value("id:composer")).toBe("");

  const other = fullDisk();
  const leaving = await other.start();
  await hasDraft(leaving, "Order 20 more");
  other.state.full = false;
  await leaving.press("role:button[Your account]");
  await leaving.press("role:menuitem[Sign out]");
  await leaving.waitUntil(() => other.servers.ended.length === 1);
  await leaving.waitUntil(() => !other.state.disk[own("left")]);
  const next = await other.start();
  await next.waitFor("text:Welcome to Setall");
  expect(Object.keys(other.state.disk).filter((name) => /^(token|written|left)/.test(name))).toEqual([]);
  expect(servers.ended).toEqual([]);
});

test("takes an older version's session and draft along when the person signs out of that server without a network", async () => {
  const { servers, start } = shared();
  servers.down = true;
  const app = await start("nsh run", older("local", "For my eyes only"));
  await app.press("role:button[Your account]");
  await app.press("role:menuitem[Sign out]");
  await app.waitFor("role:button[Continue in your browser]");
  await app.waitUntil(() => !app.storage()[own("token")] && !app.storage()[own("written")]);
  expect(Object.values(app.storage()).filter((entry) => entry.includes("For my eyes only"))).toEqual([]);
  servers.down = false;
  const later = await start("nsh run", app.storage());
  await later.waitFor("text:Welcome to Setall");
  await later.waitUntil(() => servers.ended.length === 1);
  expect([servers.ended, servers.asked]).toEqual([[`local at ${SERVER}`], []]);
});

test("has only its own server end a session that was left in an older version", async () => {
  const { servers, start } = shared();
  const app = await start("package", { opened: "1", left: "local" });
  await app.waitFor("text:Welcome to Setall");
  await app.wait(300);
  expect([servers.asked, servers.ended]).toEqual([[], []]);

  const local = await start("nsh run", app.storage());
  await local.waitUntil(() => servers.ended.length === 1);
  await local.waitUntil(() => !local.storage()[own("left")]);
  expect(servers.ended).toEqual([`local at ${SERVER}`]);
});

test("signs in and out on a device whose disk is full", async () => {
  const { exchanged, network } = signInServer();
  const ended: string[] = [];
  // The system keeps what it was given until the app closes, and says that it is not on the disk.
  const kept = new Map<string, string>();
  const full = () => { throw Object.assign(new Error("No space left on device"), { code: "ENOSPC" }); };
  const app = await open("./App.tsx", {
    ...COMPUTER,
    modules: { nsh: {
      "Storage.getItem": async (name: string) => kept.get(name) ?? null,
      "Storage.setItem": async (name: string, value: string) => { kept.set(name, value); full(); },
      "Storage.removeItem": async (name: string) => { kept.delete(name); full(); },
    } },
    network: {
      ...offers(...EVERY), ...network, [CONTEXT]: context({ id: "org", name: "Green Foods" }),
      [`POST ${SERVER}/api/auth/sign-out`]: ({ headers }) => { ended.push(headers.authorization!); return { body: { success: true } }; },
    },
  });
  await app.press("role:button[Continue in your browser]");
  await app.waitUntil(() => app.openedUrls().length === 1);
  await app.openWithUrl(`waka://signed-in?code=issued&state=${new URL(app.openedUrls()[0]!).searchParams.get("state")}`);
  await app.waitFor("id:team-pill");
  expect(exchanged.length).toBe(1);

  await app.press("role:button[Your account]");
  await app.press("role:menuitem[Sign out]");
  await app.waitFor("role:button[Continue in your browser]");
  await app.waitUntil(() => ended.length === 1);
  expect([ended, kept.has(own("token"))]).toEqual([[`Bearer ${TOKEN}`], false]);
});

test("offers to restart once a new version is there", async () => {
  const done: string[] = [];
  const app = await open("./App.tsx", {
    ...COMPUTER, storage: { token: TOKEN }, network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello() },
    modules: { "nsh/updater": {
      checkForUpdate: () => ({ version: "0.2.0", url: "https://waka.test/waka.zip", canInstall: true, shell: false }),
      downloadUpdate: () => { done.push("downloaded"); }, installAndRestart: () => { done.push("restarted"); },
    } },
  });
  await app.press("role:button[Restart to update]");
  expect(done).toEqual(["downloaded", "restarted"]);
});

test("puts the bar about a new version away for the rest of the day", async () => {
  const time = new Date(2026, 11, 30, 9, 0);
  const app = await open("./App.tsx", {
    ...COMPUTER, clock: { time }, storage: { token: TOKEN }, network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello() },
    modules: { "nsh/updater": { checkForUpdate: () => ({ version: "0.2.0", url: "https://waka.test/waka.zip", canInstall: true, shell: false }), downloadUpdate: () => {}, installAndRestart: () => {} } },
  });
  await app.waitFor("id:update-bar");
  await app.press("id:update-bar >> role:button[Close]");
  await app.waitFor("id:update-bar", { state: "gone" });
  await app.clock!.fastForward(7 * 3_600_000);
  await app.wait(100);
  expect(app.count("id:update-bar")).toBe(0);
  await app.clock!.fastForward(12 * 3_600_000);
  await app.waitFor("id:update-bar");
});

test("says at a setting of the computer why it did not change, until the person changes something else", async () => {
  const app = await open("./App.tsx", {
    ...COMPUTER, storage: { token: TOKEN }, network: { [CONTEXT]: context({ id: "org", name: "Green Foods" }), [`GET ${SERVER}/eve/v1/web`]: hello() },
    modules: { "nsh/desktop": { "Application.launchAtLogin": () => false, "Application.setLaunchAtLogin": () => { throw new Error("denied"); } } },
  });
  await app.waitFor("id:ask");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:computer");
  await app.press("text:Open when the computer starts");
  await app.waitFor("id:set-login >> text:Couldn't change this. Allow Setall in your computer's settings.");
  await app.press("text:Keep running when the window is closed");
  await app.waitFor("id:set-login >> text:Couldn't change this. Allow Setall in your computer's settings.", { state: "gone" });
});
