import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, JobList, MemberContext, TemplateList, WaitingRequests } from "../../packages/protocol/src/api";

// Headless only: what a conversation shows between two answers of the server, on a computer unless a test says otherwise.
const SERVER = "http://localhost:3000";
const ORG = `${SERVER}/api/orgs/org`;
const CHAT = `${SERVER}/eve/v1/web`;
const STREAM = { "content-type": "text/event-stream" };

type Message = ChatHistory["messages"][number];
type Request = { url: string; body?: string | null };
type Options = NonNullable<Parameters<typeof open>[1]>;

const say = (id: string, role: Message["role"], text: string, at?: Date): Message =>
  ({ id, role, parts: [{ type: "text", text }], ...(at && { metadata: { at: at.toISOString() } }) }) as Message;
const words = (delta: string) => `data: ${JSON.stringify({ type: "text-delta", id: "r", delta })}\n\n`;
const doing = (title: string) => `data: ${JSON.stringify({ type: "data-task", id: "progress", data: { status: "in_progress", title } })}\n\n`;
/** A day and a time of the person's own clock, so many days ago. */
const ago = (days: number, hour: number) => { const at = new Date(); at.setDate(at.getDate() - days); at.setHours(hour, 5, 0, 0); return at; };

/** A server that holds a conversation. `post` answers what the person sends. */
function waka(messages: Message[], post: (id: string, text: string) => unknown) {
  const sent: string[] = [];
  const state = { messages, handled: [] as string[], pending: [] as string[] };
  return {
    sent, state,
    network: {
      [`GET ${SERVER}/eve/v1/web/requests`]: { body: { items: [] } satisfies WaitingRequests },
      [`GET ${CHAT}*`]: () => ({ body: { messages: state.messages, pending: state.pending, handled: state.handled } satisfies ChatHistory }),
      [`POST ${CHAT}`]: ({ body }: Request) => {
        const [message] = (JSON.parse(body!) as { messages: { id: string; parts: { text: string }[] }[] }).messages;
        sent.push(message!.parts[0]!.text);
        return post(message!.id, message!.parts[0]!.text);
      },
    },
  };
}

async function openChat(network: object, options: Partial<Options> = {}) {
  const app = await open("./App.tsx", {
    platform: "macos", width: 1280, height: 800, locale: "en-GB", localeSettings: { languages: ["en"], hourCycle: "h23" },
    storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" },
    ...options,
    network: {
      ...network,
      [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
      [`GET ${ORG}/jobs`]: { body: { mine: [], team: [] } satisfies JobList },
    } as Options["network"],
  });
  await app.waitFor("id:ask");
  if (!app.count("id:composer")) await app.press("id:ask");
  await app.waitFor("id:composer");
  return app;
}

async function send(app: App, text: string) {
  await app.type("id:composer", text);
  await app.press("role:button[Send]");
}

const HELLO = say("hello", "assistant", "Hi, I'm Setall.");

test("holds the place of a reply from the moment a message is sent, says there what Setall does, and fills it with the reply", async () => {
  const server = waka([HELLO], (id, text) => {
    server.state.messages = [HELLO, say(id, "user", text), say(`reply:${id}:s:t`, "assistant", "Sales are up 12%.")];
    server.state.handled = [id];
    return { headers: STREAM, body: "", parts: [{ body: doing("Reading Shopify…"), delay: 400 }, { body: words("Sales are up"), delay: 600 }, { body: words(" 12%."), delay: 600 }] };
  });
  const app = await openChat(server.network);
  await send(app, "How are sales?");
  await app.waitFor("id:working");
  // The message stands over it at once.
  expect(app.texts()).toContain("How are sales?");
  await app.waitFor("id:working >> text:Reading Shopify…");
  await app.waitFor("text:Sales are up");
  // It goes on under the first words.
  expect(app.shows("id:working")).toBe(true);
  await app.waitFor("text:Sales are up 12%.");
  await app.waitFor("id:working", { state: "gone" });
  await app.waitFor("role:button[Send]");
  expect(app.texts().filter((text) => text === "Sales are up 12%.")).toEqual(["Sales are up 12%."]);
});

test("copies a message with its button and from the menu of a right click, and says so", async () => {
  const alone = await openChat(waka([say("a", "assistant", "They are **up 12%**.")], () => ({ status: 503 })).network);
  await alone.press("id:copy");
  await alone.waitUntil(() => alone.clipboard() === "They are up 12%.");
  await alone.waitFor("role:button[Copied]");
  const app = await openChat(waka([HELLO, say("q", "user", "How are **sales**?\nAnd stock?")], () => ({ status: 503 })).network);
  // On the words themselves, which can be selected and so take the right button first. What the member wrote stays as it is.
  for (const [words, text] of [["Hi, I'm Setall.", "Hi, I'm Setall."], ["How are **sales**?\nAnd stock?", "How are **sales**?\nAnd stock?"]]) {
    await app.rightClick(`text:${words}`);
    await app.waitUntil(() => app.menu() !== null);
    expect(app.menu()!.map((item) => "label" in item && item.label)).toEqual(["Copy message"]);
    await app.chooseMenuItem("Copy message");
    await app.waitUntil(() => app.clipboard() === text);
  }
});

test("copies a reply as people read it, with its looks for mail and documents, and code as it is", async () => {
  const reply = [
    "## What I found", "Fernhill is **cheaper**, see [its page](https://fernhill.test/a?b=1&c=2) and [our plan](/p/plan).", "| Shop | Price |\n| --- | ---: |\n| Ours | $129 |\n| R&D | *$125* |",
    "- Wool only\n  - No <mixes>\n- No bundles", "3. Keep it\n4. Match it", "> Until Monday", "```js\nif (a < b) {\n  run();\n}\n```",
  ].join("\n\n");
  const app = await openChat(waka([say("a", "assistant", reply)], () => ({ status: 503 })).network);
  await app.press("id:copy >> nth=1");
  await app.waitUntil(() => app.clipboard() !== null);
  const { text, html } = app.clipboardItem()!;
  expect(text).toBe([
    "What I found", `Fernhill is cheaper, see its page (https://fernhill.test/a?b=1&c=2) and our plan (${SERVER}/p/plan).`, "Shop\tPrice\nOurs\t$129\nR&D\t$125",
    "- Wool only\n  - No <mixes>\n- No bundles", "3. Keep it\n4. Match it", "Until Monday", "if (a < b) {\n  run();\n}",
  ].join("\n\n"));
  for (const part of [
    "<h2>What I found</h2>", "<strong>cheaper</strong>", '<a href="https://fernhill.test/a?b=1&amp;c=2">its page</a>', `<a href="${SERVER}/p/plan">our plan</a>`, "R&amp;D</td>", 'text-align:right"><em>$125</em></td>',
    "<ul><li>Wool only<ul><li>No &lt;mixes&gt;</li></ul></li><li>No bundles</li></ul>", '<ol start="3"><li>Keep it</li><li>Match it</li></ol>', "<blockquote><p>Until Monday</p></blockquote>", "<pre><code>if (a &lt; b) {\n  run();\n}</code></pre>",
  ]) expect(html).toContain(part);
  // The button over the code gives the code alone.
  await app.press("id:code >> id:copy");
  await app.waitUntil(() => app.clipboard() === "if (a < b) {\n  run();\n}");
  expect(app.clipboardItem()?.html ?? null).toBe(null);
});

test("copies the member's own message on a phone from the menu of a held finger, which says so, and writes it once more", async () => {
  const app = await openChat(waka([HELLO, say("q", "user", "How are sales?")], () => ({ status: 503 })).network, { platform: "ios", width: 390, height: 844 });
  await app.longPress("text:How are sales?");
  await app.press("role:menuitem[Copy]");
  await app.waitFor("role:menuitem[Copied]");
  expect(app.clipboard()).toBe("How are sales?");
  await app.waitFor("role:menuitem[Copied]", { state: "gone" });
  await app.longPress("text:How are sales?");
  await app.waitFor("role:menuitem[Copy]");
  await app.press("role:menuitem[Edit as new message]");
  await app.waitUntil(() => app.value("id:composer") === "How are sales?");
  // What stands in the composer is not lost to another message.
  await app.longPress("id:own");
  await app.waitFor("role:menuitem[Copy]");
  expect(app.count("role:menuitem[Edit as new message]")).toBe(0);
});

test("offers the way back to the end only to a person who reads further up, and marks it when something new comes", async () => {
  const long = Array.from({ length: 30 }, (_, index) => say(`m${index}`, "assistant", `Line ${index}`));
  const server = waka(long, () => ({ status: 503 }));
  const app = await openChat(server.network);
  await app.waitFor("text:Line 29");
  expect(app.count("id:latest")).toBe(0);
  await app.scroll("id:messages", -600);
  await app.waitFor("id:latest");
  expect(app.count("id:latest-new")).toBe(0);
  server.state.messages = [...long, say("new", "assistant", "Something new")];
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitFor("id:latest-new");
  await app.press("role:button[New message. Go to it]");
  await app.waitFor("text:Something new");
  await app.waitFor("id:latest", { state: "gone" });
});

test("keeps the fill of Stop and of the way back to the end under the pointer, in the dark too", async () => {
  for (const [colorScheme, stop, latest] of [["light", ["#111111ff", "#111111d9"], ["#ffffffff", "#f7f7f7ff"]], ["dark", ["#f4f4f4ff", "#f4f4f4d9"], ["#1a1a1aff", "#212121ff"]]] as const) {
    const long = Array.from({ length: 30 }, (_, index) => say(`m${index}`, "assistant", `Line ${index}`));
    const app = await openChat(waka(long, () => ({ headers: STREAM, body: "", parts: [{ body: words("Yes"), delay: 20_000 }] })).network, { colorScheme });
    const fills = async (button: string) => {
      const rest = app.viewStyle(button)!.backgroundColor;
      await app.hover(button);
      return [rest, app.viewStyle(button)!.backgroundColor];
    };
    await app.waitFor("text:Line 29");
    await app.scroll("id:messages", -600);
    await app.waitFor("id:latest");
    // The messages run on behind this one, so its fill lets nothing through.
    expect(await fills("id:latest")).toEqual([...latest]);
    await send(app, "How are sales?");
    await app.waitFor("role:button[Stop]");
    expect(await fills("role:button[Stop]")).toEqual([...stop]);
  }
});

test("gives a long answer a second line on a small phone", async () => {
  const label = "Ja, bitte an alle Kundinnen und Kunden mit offenen Bestellungen senden";
  const app = await openChat({
    ...waka([HELLO], () => ({ status: 503 })).network,
    [`GET ${SERVER}/eve/v1/web/requests`]: { body: { items: [{ key: "k", platform: "telegram", text: "Send this?", options: [{ id: "yes", label }, { id: "no", label: "Nein" }] }] } satisfies WaitingRequests },
  }, { platform: "ios", width: 320, height: 640 });
  await app.waitFor(`role:button[${label}]`);
  const [button, text, short] = [app.layout(`role:button[${label}]`)!, app.layout(`text:${label}`)!, app.layout("role:button[Nein]")!];
  expect(button.x + button.width).toBeLessThanOrEqual(320);
  expect([text.x > button.x, text.x + text.width < button.x + button.width, button.height > short.height]).toEqual([true, true, true]);
});

test("names the day where it changes, and no day in a conversation of today alone", async () => {
  const today = [say("a", "assistant", "Good morning.", ago(0, 0)), say("b", "user", "Morning!", ago(0, 0))];
  const alone = await openChat(waka(today, () => ({ status: 503 })).network);
  await alone.waitFor("text:Morning!");
  expect(alone.count("id:day")).toBe(0);
  const both = await openChat(waka([say("old", "user", "Send the invoice", ago(1, 9)), say("later", "assistant", "It is out.", ago(1, 9)), ...today], () => ({ status: 503 })).network);
  await both.waitFor("text:Morning!");
  expect(both.texts("id:day")).toEqual(["Yesterday", "Today"]);
});

test("keeps a message that did not go out where it was written, and sends it again only when the person asks", async () => {
  let up = false;
  const server = waka([HELLO], (id, text) => {
    if (!up) return { status: 503 };
    server.state.messages = [HELLO, say(id, "user", text), say(`reply:${id}:s:t`, "assistant", "On its way.")];
    server.state.handled = [id];
    return { headers: STREAM, body: words("On its way.") };
  });
  const app = await openChat(server.network);
  await send(app, "Order 20 throws");
  await app.waitFor("id:unsent >> text:Not sent", { timeout: 15_000 });
  // The words stand there alone. What the person writes next is never mixed with them.
  expect(app.value("id:composer")).toBe("");
  expect(app.enabled("role:button[Edit Order 20 throws]")).toBe(true);
  await app.type("id:composer", "Something else");
  expect(app.enabled("role:button[Edit Order 20 throws]")).toBe(false);
  await app.hover("id:edit");
  await app.waitFor("text:Send or clear what you're writing first");
  await app.wait(2_000);
  expect(server.sent).toEqual(["Order 20 throws"]);
  up = true;
  await app.press("role:button[Try again Order 20 throws]");
  await app.waitFor("text:On its way.");
  await app.waitFor("id:unsent", { state: "gone" });
  expect(server.sent).toEqual(["Order 20 throws", "Order 20 throws"]);
  expect(app.value("id:composer")).toBe("Something else");
});

test("takes the same words written once more for the ones that did not go out", async () => {
  let up = false;
  const server = waka([HELLO], (id, text) => {
    if (!up) return { status: 503 };
    server.state.messages = [HELLO, say(id, "user", text), say(`reply:${id}:s:t`, "assistant", "On its way.")];
    server.state.handled = [id];
    return { headers: STREAM, body: words("On its way.") };
  });
  const app = await openChat(server.network);
  await send(app, "Order 20 throws");
  await app.waitFor("id:unsent", { timeout: 15_000 });
  up = true;
  await send(app, "Order 20 throws");
  await app.waitFor("text:On its way.");
  await app.waitFor("id:unsent", { state: "gone" });
  expect(server.sent).toEqual(["Order 20 throws", "Order 20 throws"]);
  expect(app.texts().filter((text) => text === "Order 20 throws")).toEqual(["Order 20 throws"]);
});

/** A server that works on a message until it is told to stop, and takes `slow` ms to do so. */
function stoppable(slow: number) {
  const stops: string[] = [];
  let stopped = false;
  const server = waka([HELLO], (id, text) => {
    stopped = false;
    server.state.messages = [HELLO, say(id, "user", text)];
    server.state.pending = [id];
    return { headers: STREAM, body: "", parts: [{ body: doing("Reading Shopify…"), delay: 200 }] };
  });
  const network = {
    ...server.network,
    [`GET ${CHAT}*`]: () => ({ body: { messages: server.state.messages, pending: stopped ? [] : server.state.pending, handled: stopped ? server.state.pending : [] } satisfies ChatHistory }),
    [`DELETE ${CHAT}*`]: ({ url }: Request) => { stops.push(new URL(url).searchParams.get("messageId")!); stopped = true; return { delay: slow, body: {} }; },
  };
  return { network, stops };
}

test("says that it stops from the press on, however long the server takes", async () => {
  const { network, stops } = stoppable(1_500);
  const app = await openChat(network);
  await send(app, "How are sales?");
  await app.waitFor("id:working >> text:Reading Shopify…");
  await app.press("role:button[Stop]");
  await app.waitFor("role:button[Stopping…]");
  await app.waitFor("id:working >> text:Stopping…");
  // A second press has nothing to do.
  await app.press("role:button[Stopping…]").catch(() => null);
  await app.keyboard.press("escape");
  await app.waitFor("role:button[Send]", { timeout: 10_000 });
  expect(stops.length).toBe(1);
});

test("stops the reply with Escape from the empty composer, and leaves the key to whatever is open", async () => {
  const { network, stops } = stoppable(0);
  const app = await openChat(network);
  await app.type("id:composer", "How are sales?");
  await app.keyboard.press("enter");
  await app.waitFor("id:working >> text:Reading Shopify…");
  await app.type("id:composer", "And");
  await app.keyboard.press("escape");
  await app.clear("id:composer");
  for (const [open, shown] of [["id:team-pill", "role:menuitem"], ["role:button[Your account]", "role:menuitem"], ["mod+k", "role:dialog"]] as const) {
    if (open === "mod+k") await app.keyboard.press(open);
    else await app.press(open);
    await app.waitFor(shown);
    await app.keyboard.press("escape");
    await app.waitFor(shown, { state: "gone" });
  }
  await app.wait(300);
  expect(stops).toEqual([]);
  await app.hover("role:button[Stop]");
  await app.waitFor("text:Esc");
  // Puts the cursor there, too.
  await app.clear("id:composer");
  await app.keyboard.press("escape");
  await app.waitFor("role:button[Send]", { timeout: 10_000 });
  expect(stops.length).toBe(1);

  // Also after a message that went out with a press on Send.
  for (const os of ["macos", "windows"] as const) {
    const pressed = stoppable(0);
    const other = await openChat(pressed.network, { platform: os });
    await send(other, "How are sales?");
    await other.waitFor("id:working >> text:Reading Shopify…");
    await other.keyboard.press("escape");
    await other.waitUntil(() => pressed.stops.length === 1);
  }
});

test("shows where the messages will be while a conversation loads, and a way to try again when it does not", async () => {
  const server = waka([HELLO], () => ({ status: 503 }));
  const app = await openChat({ ...server.network, [`GET ${CHAT}*`]: { delay: 1_500, body: { messages: [HELLO], pending: [], handled: [] } } });
  await app.waitFor("id:skeleton");
  await app.waitFor("text:Hi, I'm Setall.");
  expect(app.count("id:skeleton")).toBe(0);

  let fails = true;
  const other = await openChat({ ...server.network, [`GET ${CHAT}*`]: () => fails ? { status: 503 } : { body: { messages: [HELLO], pending: [], handled: [] } } });
  await other.waitFor("id:load-failed");
  fails = false;
  await other.press("id:load-failed >> role:button[Try again]");
  await other.waitFor("text:Hi, I'm Setall.");
});

test("offers what to begin with on a computer, from the team's own templates, and asks for it with one press", async () => {
  const server = waka([HELLO], (id, text) => {
    server.state.messages = [HELLO, say(id, "user", text), say(`reply:${id}:s:t`, "assistant", "Which channel?")];
    server.state.handled = [id];
    return { headers: STREAM, body: words("Which channel?") };
  });
  const templates = { items: [{ id: "digest", title: "Daily Slack digest", summary: "", suggestedCadence: "Weekdays", setupPrompt: "Set up a daily Slack digest", recommendedTools: ["slack"] }] };
  const app = await openChat({ ...server.network, [`GET ${ORG}/automation-templates*`]: { body: templates as unknown as TemplateList } });
  await app.waitFor("id:ideas >> text:Uses Slack");
  await app.press("text:Daily Slack digest");
  await app.waitFor("text:Which channel?");
  expect(server.sent).toEqual(["Set up a daily Slack digest"]);
  expect(app.count("id:ideas")).toBe(0);
});

test("discards a recording on a computer with Escape, as its button says", async () => {
  const app = await openChat(waka([HELLO], () => ({ status: 503 })).network);
  await app.waitFor("text:Hi, I'm Setall.");
  await app.type("id:composer", "Report");
  await app.press("role:button[Speak]");
  await app.hover("role:button[Discard recording]");
  await app.waitFor("text:Esc");
  await app.keyboard.press("escape");
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe("Report");
});
