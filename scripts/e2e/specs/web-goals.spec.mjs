// The Goals pages: a web goal from the first sentence to its result, what a teammate shares, and goals that live in Slack.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { visitorPage } from "../analytics-page.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

const PHONE = { width: 390, height: 844 };
const CREDIT = 2_500;
const hours = (count) => new Date(Date.now() + count * 3_600_000).toISOString();
const days = (count) => hours(count * 24);

// Keep an already open tab stale until it submits an action the owner has just revoked.
async function holdGoalRefresh(page, goal) {
  const path = `**/api/orgs/*/goals/${goal}`;
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const hold = async route => {
    if (route.request().method() === "GET") await ready;
    await route.continue();
  };
  await page.route(path, hold);
  return async () => { release(); await page.unroute(path, hold); };
}

/** A team with an admin, Ada, and a member, Bob, on a web server that has goals in Slack and in web chat. */
async function workspace(t, env = {}) {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Paper Kite");
  const bob = await t.member(ada, team, "Bob");
  const memberOf = async (user) => (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const members = new Map([[ada, await memberOf(ada)], [bob, await memberOf(bob)]]);
  /** A channel with `people` is private, and those are the emails of who is in it. */
  const channels = { CRESEARCH: { name: "customer-research" }, CSUPPORT: { name: "support" }, CLEGAL: { name: "legal", people: [] } };
  // One Slack workspace belongs to one team, and the tests share a database.
  const teamId = "TGOALS" + randomUUID().slice(0, 8).toUpperCase();
  const fake = await startFakeSlack({ teamId, handleRequest: async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const fields = new URLSearchParams(body), channel = fields.get("channel"), email = fields.get("email"), room = channels[channel];
    const answers = {
      "conversations.info": room && { channel: { id: channel, name: room.name, is_channel: true, is_private: !!room.people, is_shared: false, is_member: true } },
      "conversations.members": room && { members: ["UBOT", ...(room.people ?? []).map((each) => "U:" + each)] },
      "users.lookupByEmail": { user: { id: "U:" + email, team_id: teamId, is_restricted: false, profile: { email } } },
      "conversations.list": { channels: [] },
      "chat.getPermalink": { permalink: `https://paperkite.slack.com/archives/${channel}/p${fields.get("message_ts")?.replace(".", "")}` },
    };
    const data = answers[req.url.split("/").at(-1)];
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: Boolean(data), ...data }));
  } });

  let thread = 0;
  /** Goals start in a chat, so they are written to the database the way the goal service leaves them. */
  async function seed(user, { title, channel, conversation, status = "active", board, next = null, cap = 500, spent = 0, ended = 0, visibility }) {
    const [chat, id] = [randomUUID(), randomUUID()];
    const direct = !channel || channel.startsWith("D");
    await t.query('INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [chat, team.id, channel ? "slack" : "web", channel ? `${channel}:1700000000.${String(++thread).padStart(6, "0")}` : `web:${members.get(user)}:${conversation}`, direct ? "p2p" : "group", members.get(user)]);
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
        kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'once',date_trunc('minute',now()),'conversation','UTC',now()+$12*interval '1 second',$13)`,
    [id, team.id, user.userId, chat, title, board.doneWhen, cap * CREDIT, JSON.stringify({ log: [], ...board }), status, next,
      visibility ?? (direct ? "personal" : "org"), -(++thread), hours(-ended)]);
    if (spent) await spend(id, spent);
    return id;
  }
  async function spend(id, credits) {
    const turn = randomUUID(), [{ chatId }] = await t.query('SELECT "chatId" FROM reminder WHERE id=$1', [id]);
    await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd") VALUES
      ($1,$2,$3,'user','[]',NULL,$1,NULL), ('eve-'||$1,$2,$3,'user','[]',NULL,'eve-'||$1,NULL), ($4,$2,$3,'assistant','[]','done','eve-'||$1,$5)`,
    [turn, team.id, chatId, randomUUID(), credits * CREDIT]);
    await t.query('INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","messageId") VALUES ($1,$2,now(),$3)', [randomUUID(), id, turn]);
  }
  const board = (id, patch) => t.query("UPDATE reminder SET board = jsonb_strip_nulls(board || $2::jsonb) WHERE id=$1", [id, JSON.stringify(patch)]);
  const web = env === null ? { url: t.base, stop: async () => {} } : await t.stack.startWeb("slack-configured", { ...fake.env, ...env });
  return { ada, bob, team, members, channels, seed, spend, board, web, async close() { await web.stop(); await fake.close(); } };
}

async function addToSlack(page, web) {
  await page.goto(web.url + "/channels");
  await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("link", { name: "Allow" }).click();
  await goalsLink(page).waitFor({ timeout: 60_000 });
}

/** The pages in the navigation. The + beside Chat has only an icon. */
const nav = (page) => page.locator('[data-sidebar="menu"]').getByRole("link").filter({ hasText: /\S/ });
const goalsLink = (page) => nav(page).filter({ hasText: "Goals" });
async function fits(t, page, name) {
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits its screen`);
}

/** Both themes, on a computer and on a phone. */
async function looks(t, page, name, caption) {
  const size = page.viewportSize();
  for (const [width, viewport] of [["1440", { width: 1440, height: 900 }], ["390", PHONE]]) {
    await page.setViewportSize(viewport);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await fits(t, page, `${name}-${width}-${theme}`);
      await t.screenshot(page, `${name}-${width}-${theme}`, { caption });
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.setViewportSize(size);
}

/** The cards a conversation shows, open or decided. */
const cardsIn = (page) => page.locator("[data-slot=chat-approval-card]");
const DATE = /^(Today|[A-Z][a-z]{2} \d{1,2})$/;
const dateOf = (at) => new Intl.DateTimeFormat("en", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(at));
/** What can be pressed there. Whoever may read Waka's words can copy them. */
const buttonsIn = (main) => main.getByRole("button").evaluateAll((all) => all.map((button) => button.ariaLabel ?? button.innerText));
/** What stands in the conversation, from its start to its end. */
const column = (page) => page.getByRole("log").locator("> div > div > *").allInnerTexts();

const sse = (...parts) => [...parts.map((part) => JSON.stringify(part)), "[DONE]"].map((part) => `data: ${part}\n\n`).join("");
const buttons = (id, labels) => `\n\n${labels.map((label, i) => `${i + 1}. ${label}`).join("\n")}\n\n<!--waka-answers:${encodeURIComponent(JSON.stringify([id, ...labels.map((_, i) => "o" + i)]))}-->`;
const question = (id, text, options) => text + buttons(id, options);
const approval = (id, lines) => lines.join("  \n") + buttons(id, ["Approve", "Deny"]);
/** A batch card names its request in its own marker only. */
const batch = (id, heading, rows) => `<!--waka-batch:session.${id}-->\n${heading}\n${rows.map((row) => `- ${row}`).join("\n")}\n\n1. Approve\n2. Deny`;
/** The card as the goal tool and the web channel write it (lib/goal-plan.ts, agent/channels/web.ts). */
const planCard = (id, { title, cap, doneWhen, steps, accounts = [], words = ["Start this goal?", "Credit cap", "Done when", "Plan"],
  notice = ["Automatic checks can use your own accounts and team accounts."] }) => `<!--waka-goal:session.${id}-->  \n` + approval(id, [words[0], title, `${words[1]} · ${cap}`, `${words[2]} · ${doneWhen}`, words[3],
  ...steps.map((step, i) => `${i + 1}. ${step}`), ...notice, ...accounts]);

/**
 * Waka behind /eve/v1/web, as the page meets it: a history per conversation and a streamed reply to each message.
 * `answer` gets the message and returns what Waka writes, so a test can change the goal in the database in between.
 * It returns null for a click the server refuses, which leaves nothing in the history, and "" when only a card for someone else follows.
 * A click or the words under a card go on with the turn that asked. What a check writes has no message in its ID, so neither has what
 * follows an answer to it. While the goal is `paused`, words are a message of their own.
 * Pages of several members share `all`. Each says who its `viewer` is, and a `shared` history names who wrote what. Its owner knows the
 * conversation by a short name, everyone else by its full address. Whoever is `removed` finds nothing there, and a `reader` cannot write. While it is `quiet`, a history
 * is not answered, so only what the member does can show that. One that is `late` waits for that promise. A talk nobody goes on with is `dropped`.
 */
async function talks(page, answer, { all = new Map(), viewer } = {}) {
  const seen = ({ by, ...message }) => by && by.memberId !== viewer?.memberId ? { ...message, metadata: { ...message.metadata, author: by } } : message;
  const of = (address) => {
    const id = address.split(":").at(-1);
    return all.get(id) ?? all.set(id, { messages: [] }).get(id);
  };
  await page.route("**/eve/v1/web**", async (route) => {
    const request = route.request(), posted = request.method() === "POST" ? request.postDataJSON() : null;
    const asked = of(posted?.id ?? new URL(request.url()).searchParams.get("conversation") ?? "chat");
    if (!posted && request.method() === "GET" && asked.quiet) return;
    if (request.method() === "DELETE" && !new URL(request.url()).searchParams.has("messageId")) asked.dropped = true;
    if (request.method() === "GET") await asked.late;
    if (viewer && asked.removed === viewer.memberId) return route.fulfill({ status: 404 });
    if (viewer && posted && asked.reader === viewer.memberId) return route.fulfill({ status: 409, json: { error: "not_in_goal" } });
    if (!posted) {
      const { messages, goalId, running } = asked, handled = new URL(request.url()).searchParams.getAll("watch").filter((id) => id !== running);
      return route.fulfill({ json: { messages: messages.map(seen), handled, ...(goalId && { goalId }), ...(running && { running: { messageId: running, elapsedMs: 1_000 } }) } });
    }
    const body = posted, message = body.messages.at(-1), talk = asked;
    const said = message.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
    talk.messages.push({ ...message, metadata: { at: new Date().toISOString() }, ...(talk.shared && { by: viewer }) });
    if (!talk.shared) talk.running = message.id;
    const text = await answer({ said, metadata: message.metadata, conversation: body.id, talk });
    if (text === null) {
      talk.messages.splice(talk.messages.findIndex(({ id }) => id === message.id), 1);
      delete talk.running;
      return route.fulfill({ status: 409 });
    }
    const card = /^\[waka:answer:([^\]]+)\]/.exec(said)?.[1] ?? (talk.paused ? undefined : message.metadata?.open);
    const check = talk.messages.some(({ id, parts }) => card && id.startsWith("reply::") && (parts[0].text.includes(encodeURIComponent(`["${card}"`)) || parts[0].text.includes(`.${card}-->`)));
    const id = `reply:${check ? "" : encodeURIComponent(message.id)}:${talk.messages.length}`;
    if (text) talk.messages.push({ id, role: "assistant", parts: [{ type: "text", text }], metadata: { at: new Date().toISOString() } });
    delete talk.running;
    await route.fulfill({
      headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
      body: sse({ type: "start", messageId: id }, ...(text ? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: text }, { type: "text-end", id: "t" }] : []), { type: "finish" }),
    }).catch(() => undefined);
  });
  return { of, all };
}

test("goals: from the first sentence to the result", async (t) => {
  const { ada, bob, members, seed, spend, board, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  try {
    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    const PLAN = { title: "Book ten café interviews", cap: 3000, doneWhen: "Ten interviews have a confirmed time", steps: ["Pick 30 cafés", "Write the invitation", "Invite in batches", "Fill the open slots"] };
    const sent = [];
    let goalId, approvedInHistory, late, thinking, pausedElsewhere = false, starts = true;
    const conversations = await talks(page, async ({ said, metadata, conversation, talk }) => {
      sent.push({ said, metadata });
      if (said.startsWith("Book ten")) return question("which", "Which customers should I ask? I found two groups.", ["Bought twice", "Everyone"]);
      if (said.startsWith("[waka:answer:which]")) return planCard("plan-1", PLAN);
      if (said === "Leave out the last step") return planCard("plan-2", { ...PLAN, steps: PLAN.steps.slice(0, 3), accounts: ["gmail · ada@paperkite.example", "posthog · Team PostHog", "posthog · Café analytics", "google_search_console · Team Google Search Console"] });
      if (said.startsWith("[waka:answer:plan-2]")) {
        goalId = await seed(ada, {
          title: PLAN.title, conversation, cap: Number(metadata.goalCap), next: hours(20),
          board: { doneWhen: PLAN.doneWhen, plan: PLAN.steps.slice(0, 3).map((step) => ({ step, done: false })) },
        });
        talk.goalId = goalId;
        // The page has to notice the goal while Waka still writes.
        await approvedInHistory;
        return "On it. I start with the list of cafés.";
      }
      if (said.startsWith("[waka:answer:saturday]")) {
        await board(goalId, { waitingFor: "Send this email?", approval: "Send this email?" });
        return approval("mail", ["Send this email?", "To: robin@harbor.example", "Subject: Saturday at 14:00", "Hi Robin,", "Saturday at 14:00 works."]);
      }
      if (said.startsWith("[waka:answer:mail]")) {
        if (pausedElsewhere) {
          pausedElsewhere = false;
          await setStatus("paused");
          return null;
        }
        await board(goalId, { waitingFor: null, approval: null, waitingSince: null });
        return "Sent. The time is in your calendar.";
      }
      if (said.startsWith("Compare")) return planCard("later", { ...PLAN, title: said });
      if (said.startsWith("[waka:answer:later]")) {
        if (talk.dropped) return null;
        if (!starts) return "The goal did not start.";
        talk.goalId = await seed(ada, {
          title: talk.messages[0].parts[0].text, conversation, cap: Number(metadata.goalCap), next: hours(20),
          board: { doneWhen: PLAN.doneWhen, plan: PLAN.steps.map((step) => ({ step, done: false })) },
        });
        talk.late = late;
        return "On it.";
      }
      if (said.startsWith("Raise the cap")) return approval("raise", ["Change this goal’s credit cap?", PLAN.title, "Credit cap · 5000"]);
      if (said.startsWith("[waka:answer:raise]")) return "The cap stays as it is.";
      if (said === "Let me think") await thinking;
      return `Noted: ${said}`;
    });
    const setStatus = (status) => t.query("UPDATE reminder SET status=$2 WHERE id=$1", [goalId, status]);
    const main = page.getByRole("main");
    const box = page.getByRole("textbox", { name: "Message Setall" });
    const facts = page.getByRole("complementary", { name: "Plan and credits" });
    const chat = page.getByRole("log");
    const settled = (text, outcome) => page.locator(`[data-slot=chat-approval-card][data-outcome=${outcome}]`).filter({ hasText: text });
    const ask = page.getByRole("textbox", { name: "What result do you want?" });
    const create = page.getByRole("button", { name: "Create" });
    /** From the goal to the list and back with the browser's button. */
    const awayAndBack = async (id) => {
      await goalsLink(page).click();
      await main.getByRole("link", { name: "New goal" }).waitFor();
      await page.goBack();
      await page.waitForURL(`**/goals/${id}`);
      await facts.getByText("Pick 30 cafés").waitFor({ timeout: 30_000 });
      t.assert.equal(await ask.count(), 0, "the goal, not the question for a new one");
    };
    const scroller = chat.locator("> div").first();
    const atEnd = async () => await scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop) < 2;
    /** A message of many lines moves the end of the conversation up and does not cover it, also below a card taller than the page. */
    const writesLong = async (what) => {
      const message = page.locator("textarea[name=message]"), before = page.viewportSize();
      // Typed at the end, as a person does. Replacing the whole text would empty the box for a moment.
      const addLines = async (count) => { for (let i = 0; i < count; i++) await page.keyboard.insertText("\nOne line"); };
      await page.setViewportSize({ width: 1440, height: 400 });
      await message.fill("One line");
      await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await t.waitFor(async () => await atEnd() && await scroller.evaluate((element) => element.scrollTop > 0), { message: `the end of ${what}` });
      for (const lines of [2, 1, 5]) {
        await addLines(lines);
        await page.waitForTimeout(150);
        t.assert.ok(await atEnd(), `${what}: ${lines} more lines cover its end`);
      }
      // The same on a page that opens with a little room to spare, which the message uses up.
      await message.fill("One line");
      await page.setViewportSize({ width: 1440, height: await scroller.evaluate((element) => innerHeight + element.scrollHeight - element.clientHeight) + 36 });
      await page.reload();
      await message.fill("One line", { timeout: 30_000 });
      await t.waitFor(() => scroller.evaluate((element) => element.scrollHeight === element.clientHeight), { message: `${what} to fit the page` });
      for (const lines of [2, 1, 5]) {
        await addLines(lines);
        await page.waitForTimeout(150);
        t.assert.ok(await atEnd(), `${what}: ${lines} more lines cover its end once the page is full`);
      }
      await message.fill("");
      await page.setViewportSize(before);
    };
    const event = (name, match = {}) => t.waitFor(() => t.posthog.events.find((item) => item.event === name && Object.entries(match).every(([key, value]) => item.properties[key] === value)), { message: name });

    // The empty list is where the first goal begins. An example fills the box.
    await page.goto(web.url + "/goals");
    await ask.waitFor({ timeout: 90_000 });
    t.assert.equal(await create.isDisabled(), true);
    await t.screenshot(page, "new-goal", { caption: "The first goal begins with one question." });
    await page.getByRole("button", { name: /^Collect 3 overdue invoices/ }).click();
    t.assert.match(await ask.inputValue(), /^Collect 3 overdue invoices/);
    t.assert.equal(await ask.evaluate((element) => element === document.activeElement), true);
    await ask.fill("Book ten café interviews by January 15");

    // A file dropped on the question is shown there. One that cannot be sent holds the goal back until it is removed.
    const files = main.getByRole("list", { name: "Attached files" });
    for (const file of [["big.pdf", 101 * 1024 * 1024], ["cafés.pdf", 2_000]]) {
      const dataTransfer = await page.evaluateHandle(([name, size]) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(size)], name, { type: "application/pdf" }));
        return data;
      }, file);
      await ask.dispatchEvent("drop", { dataTransfer });
    }
    await files.getByText("Over 100 MB, can’t be sent").waitFor();
    await files.locator("[data-status=ready]").filter({ hasText: "cafés.pdf" }).waitFor();
    t.assert.equal(await create.isDisabled(), true);
    await t.screenshot(page, "new-goal-files", { caption: "Files for a new goal are shown, also one that is too large." });
    await files.getByRole("button", { name: "Remove big.pdf" }).click();
    t.assert.equal(await create.isDisabled(), false);

    // A teammate shares a goal meanwhile, so the list is no longer empty. The words and the file stay.
    const theirs = await seed(bob, { title: "Shared meanwhile", conversation: "goal-" + "m".repeat(24), visibility: "org", board: { doneWhen: "Done", plan: [] } });
    let reread = null;
    const reads = async (response) => { if (new URL(response.url()).pathname.endsWith("/goals") && response.request().method() === "GET") reread = (await response.json()).goals; };
    page.on("response", reads);
    // A page that just opened ignores the first seconds of coming back to it.
    await t.waitFor(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      return reread?.length;
    }, { message: "the list to hold the teammate's goal" });
    page.off("response", reads);
    await page.waitForTimeout(300);
    t.assert.equal(await ask.inputValue(), "Book ten café interviews by January 15");
    await files.locator("[data-status=ready]").filter({ hasText: "cafés.pdf" }).waitFor();
    await t.query("DELETE FROM reminder WHERE id=$1", [theirs]);
    await ask.press("Enter");

    // The talk has an address of its own, and comes back after a reload.
    await main.getByText("Which customers should I ask?").waitFor({ timeout: 30_000 });
    t.assert.equal(new URL(page.url()).pathname, "/goals/new");
    const [conversation] = [...conversations.all.keys()].filter((id) => id !== "chat");
    t.assert.match(conversation, /^goal-[A-Za-z0-9_-]{24,}$/);
    t.assert.deepEqual(conversations.of(conversation).messages[0].parts.flatMap((part) => part.filename ?? []), ["cafés.pdf"]);
    await page.reload();
    await main.getByText("Which customers should I ask?").waitFor({ timeout: 30_000 });
    await main.getByText("Book ten café interviews by January 15").waitFor();
    await main.getByRole("button", { name: "Bought twice" }).click();

    // The plan is a card. A message changes it, and the first one takes no answer any more.
    const plans = page.locator("[data-slot=goal-plan-card]"), card = page.locator("[data-slot=goal-plan-card][data-open]");
    await card.getByRole("heading", { name: PLAN.title }).waitFor({ timeout: 30_000 });
    t.assert.deepEqual(await card.getByRole("listitem").allInnerTexts(), [...PLAN.steps, PLAN.doneWhen]);
    await card.getByText("Work begins", { exact: true }).waitFor();
    await card.getByText("As soon as you approve", { exact: true }).waitFor();
    await card.getByText("Automatic checks can use your own accounts and team accounts.").waitFor();
    await page.getByRole("textbox", { name: "Message Setall" }).or(page.locator("textarea[name=message]")).first().fill("Leave out the last step");
    await page.keyboard.press("Enter");
    await t.waitFor(async () => await card.locator("ol").getByRole("listitem").count() === 4, { message: "the new plan" });
    t.assert.deepEqual(sent.at(-1).metadata, { open: "plan-1" }, "words name the card they were written under");
    t.assert.equal(await card.count(), 1);
    t.assert.equal(await card.getByText("Fill the open slots").count(), 0);
    t.assert.equal(await plans.filter({ hasText: "This plan no longer applies" }).getByRole("button").count(), 0);
    // One row per account. The service stands beside a label that does not say it.
    t.assert.deepEqual(await card.locator("dl").getByRole("listitem").evaluateAll((rows) => rows.map((row) => [...row.children].map((part) => part.textContent))),
      [["ada@paperkite.example", "Gmail"], ["Team PostHog"], ["Café analytics", "PostHog"], ["Team Google Search Console"]]);
    await card.getByText("Automatic checks can use your own accounts and team accounts.").waitFor();

    // Activity's link opens the waiting plan on another device too, whose own new goal stays another talk. Later it leads to the goal.
    const phone = await visitorPage(t, ada, { viewport: { width: 390, height: 844 }, timezoneId: "UTC" });
    await talks(phone, () => null, { all: conversations.all });
    const link = `${web.url}/goals/new?talk=${conversation}`;
    await phone.goto(link);
    await phone.locator("[data-slot=goal-plan-card][data-open]").getByRole("heading", { name: PLAN.title }).waitFor({ timeout: 90_000 });
    const phoneAccounts = phone.locator("[data-slot=goal-plan-card][data-open] dl");
    await phoneAccounts.scrollIntoViewIfNeeded();
    t.assert.equal(await phoneAccounts.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    await t.screenshot(phone, "plan-card-phone", { caption: "The accounts of the plan on a phone.", fullPage: false });
    await phone.goto(web.url + "/goals/new");
    await phone.getByRole("textbox", { name: "What result do you want?" }).waitFor({ timeout: 30_000 });

    // The cap on the card is the cap that is approved. The goal gets its page without a reload.
    const cap = card.getByRole("textbox", { name: "Credit cap" });
    t.assert.equal(await cap.inputValue(), "3,000");
    await card.getByText("Checks this covers: about 6, more if they are simple. The work right after approval counts too.").waitFor();
    await cap.fill("400");
    await card.getByText("This may not cover one check.").waitFor();
    await cap.fill("2.5");
    t.assert.equal(await card.getByText(/cover/).count(), 0);
    await card.getByRole("button", { name: "Approve and start" }).click();
    await card.getByRole("alert").waitFor();
    t.assert.equal(await cap.evaluate((element) => element === document.activeElement), true, "a wrong cap keeps the focus");
    await cap.fill("2,500");
    await card.getByText("Checks this covers: about 5, more if they are simple.").waitFor();
    const before = sent.length;
    await cap.press("Enter");
    t.assert.deepEqual([sent.length, await card.getByRole("button", { name: "Approve and start" }).count()], [before, 1], "only the button approves");
    await t.screenshot(page, "plan-card", { caption: "The plan, its terms and two actions.", fullPage: false });
    await page.evaluate(() => { window.samePage = true; });
    let release;
    approvedInHistory = new Promise((resolve) => { release = resolve; });
    await card.getByRole("button", { name: "Approve and start" }).click();
    await page.waitForURL((url) => goalId && url.pathname === `/goals/${goalId}`, { timeout: 30_000 });
    release();
    await facts.getByText("Pick 30 cafés").waitFor();
    await main.getByText("On it. I start with the list of cafés.").waitFor();
    t.assert.equal(await page.evaluate(() => window.samePage), true, "the page did not reload");
    t.assert.deepEqual(sent.at(-1).metadata, { goalCap: "2500", answer: { interactionId: "plan-2", optionId: "o0" } });
    await plans.filter({ hasText: "You approved the plan" }).getByText("2,500", { exact: true }).waitFor();
    t.assert.equal(await facts.getByText("0 / 2,500").count(), 1);
    await facts.getByText("Checks left: about 5").waitFor();
    t.assert.equal(await facts.getByText("Your chat with Setall, outside the cap").count(), 0);
    t.assert.equal(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("waka:new-goal:"))), false, "the next new goal is another talk");
    await phone.goto(link);
    await phone.waitForURL(`**/goals/${goalId}`, { timeout: 30_000 });
    await phone.close();
    await t.screenshot(page, "goal-started", { caption: "The same conversation, now with its plan beside it." });
    await awayAndBack(goalId);

    // A question is answered where it was asked. The menu counts what waits.
    const talk = conversations.of(conversation);
    const waiting = goalsLink(page).getByLabel("1 goal is waiting for you");
    t.assert.equal(await waiting.count(), 0);
    talk.messages.push({ id: "reply::session:saturday", role: "assistant", metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text: question("saturday", "Robin can only do Saturday. Should I say yes? You wanted weekdays only.", ["Say yes", "Ask for a weekday"]) }] });
    const progress = "6 of 10 interviews booked. Five [cafés](https://paperkite.example/cafés) have not replied.";
    await board(goalId, {
      progress, waitingFor: "Robin can only do Saturday. Should I say yes?", waitingSince: hours(-2),
      plan: PLAN.steps.slice(0, 3).map((step, i) => ({ step, done: i < 1 })), log: [{ at: new Date().toISOString(), text: "Interview 6 booked: Tess, January 6" },
        { at: new Date().toISOString(), text: "名单已交付（https://paperkite.example/p/list）。下一步：发邀请。" }, { at: new Date().toISOString(), text: progress }],
    });
    await page.goto(web.url + "/goals");
    const row = main.getByRole("link", { name: /Should I say yes\?/ });
    await row.waitFor({ timeout: 30_000 });
    await row.getByText(`${PLAN.title}, waiting for 2 hours`).waitFor();
    await row.getByText("Answer", { exact: true }).waitFor();
    await waiting.waitFor();
    await t.screenshot(page, "list-waiting", { caption: "What waits comes first, led by the question itself." });
    await row.focus();
    await page.keyboard.press("Enter");
    await chat.getByText("Robin can only do Saturday. Should I say yes? You wanted weekdays only.").waitFor({ timeout: 30_000 });
    t.assert.equal(await chat.getByText(/Robin can only do Saturday/).count(), 1, "what the goal waits for is not said again");
    await chat.getByText("Interview 6 booked: Tess, January 6").waitFor();
    // An address in a Chinese sentence ends where the address does.
    t.assert.equal(await chat.getByRole("link", { name: "https://paperkite.example/p/list", exact: true }).getAttribute("href"), "https://paperkite.example/p/list");
    t.assert.equal(await chat.getByRole("link", { name: "cafés", exact: true }).getAttribute("href"), "https://paperkite.example/caf%C3%A9s");
    await facts.getByText("Continues when you decide").waitFor();
    await t.screenshot(page, "question", { caption: "The open question in the conversation, with its answers under it." });
    const answers = main.getByRole("button", { name: /^(Say yes|Ask for a weekday)$/ });
    const pause = main.getByRole("button", { name: "Pause", exact: true });
    const resume = main.getByRole("button", { name: "Resume" });
    t.assert.equal(await answers.count(), 2);
    await pause.click();
    await main.getByText("Paused. Resume the goal to decide: Robin can only do Saturday. Should I say yes?").waitFor();
    t.assert.equal(await answers.count(), 0, "a paused goal takes no answer");
    await resume.click();
    await answers.first().waitFor();
    await main.getByRole("button", { name: "Say yes" }).focus();
    await page.keyboard.press("Enter");

    // The answer leads to a card, which is read and approved.
    const focused = (locator) => () => locator.evaluate((element) => element === document.activeElement);
    await cardsIn(page).filter({ hasText: "Send this email?" }).waitFor({ timeout: 30_000 });
    await t.waitFor(focused(chat), { message: "the focus to go to the conversation" });
    await main.getByText("robin@harbor.example").waitFor();
    await main.getByRole("textbox", { name: "Message Setall" }).or(page.getByPlaceholder("Say what to change")).first().waitFor();
    await t.screenshot(page, "approval", { caption: "The email as it will go out.", fullPage: false });
    await writesLong("an open card");

    // While the goal is paused the card can be read, not answered. It is the same card once the goal goes on.
    const choices = main.getByRole("button", { name: /^(Approve|Deny)$/ });
    const held = main.getByText("Paused. Resume the goal to decide: Send this email?");
    t.assert.equal(await choices.count(), 2);
    await pause.click();
    await held.waitFor();
    t.assert.equal(await choices.count(), 0, "a paused goal takes no approval");
    await main.getByText("robin@harbor.example").waitFor();
    t.assert.equal(await settled("Send this email?", "expired").count(), 0, "the card is not closed");
    t.assert.equal(await page.getByPlaceholder("Say what to change").count(), 0);
    await t.screenshot(page, "approval-paused", { caption: "A paused goal keeps its card readable and takes no decision.", fullPage: false });
    await resume.click();
    await choices.first().waitFor();
    t.assert.equal(await choices.count(), 2);

    // Paused elsewhere, the click is refused. The page finds out why instead of showing an error, and the card is not used up,
    // also when a colleague wrote under it.
    talk.messages.push({ id: "colleague", role: "user", by: { memberId: "cleo", name: "Cleo" }, metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text: "Robin likes mornings" }] });
    await page.reload();
    await main.getByText("Robin likes mornings").waitFor({ timeout: 30_000 });
    pausedElsewhere = true;
    await choices.first().click();
    await held.waitFor();
    await t.waitFor(async () => await settled("Send this email?", "approved").count() === 0, { message: "the refused click to be taken back" });
    t.assert.equal(await choices.count(), 0);
    t.assert.equal(await main.getByRole("alert").count(), 0);
    await main.getByText("robin@harbor.example").waitFor();
    await resume.click();
    await main.getByRole("button", { name: "Approve", exact: true }).click();
    await settled("Send this email?", "approved").waitFor();
    await main.getByText("Sent. The time is in your calendar.").waitFor();
    await t.waitFor(async () => await waiting.count() === 0, { message: "the menu count to go" });
    await main.getByText("robin@harbor.example").waitFor();

    // A message is part of the conversation, below what stands.
    await box.fill("Weekdays are better");
    await box.press("Enter");
    await main.getByText("Noted: Weekdays are better").waitFor();
    t.assert.equal(sent.at(-1).metadata, undefined, "no card is open, so the words name none");

    // All of it was today, so there is no date. Over several days one stands where each begins, and what Waka wrote down is at its time.
    t.assert.equal(await chat.getByText(DATE).count(), 0, "today needs no date");
    const log = [{ at: days(-6), text: "Interview 3 booked" }, { at: days(-3), text: "Interview 4 booked" }, { at: days(-2), text: "Interview 5 booked" }, { at: hours(0), text: "Interview 6 booked" }];
    await board(goalId, { log });
    // A second later than the line above, because the two have no order within one millisecond.
    for (const message of talk.messages) message.metadata.at = hours(-6 * 24 + 1 / 3600);
    talk.messages.unshift({ id: "file", role: "user", metadata: { at: days(-8) }, parts: [{ type: "file", url: "/f", mediaType: "application/pdf", filename: "cafés_2027_final.pdf" }] });
    await page.reload();
    await chat.getByText("Interview 6 booked").waitFor({ timeout: 30_000 });
    await t.screenshot(page, "several-days", { caption: "A goal over several days, with a date where each begins." });
    t.assert.deepEqual((await column(page)).filter((text) => DATE.test(text) || /^(Interview \d booked|cafés_.*|Noted: Weekdays.*)$/.test(text)), [
      dateOf(days(-8)), "cafés_2027_final.pdf", dateOf(days(-6)), "Interview 3 booked", "Noted: Weekdays are better", dateOf(days(-3)), "Interview 4 booked", dateOf(days(-2)), "Interview 5 booked", "Today", "Interview 6 booked",
    ]);
    await box.fill("Thanks");
    await box.press("Enter");
    await main.getByText("Noted: Thanks").waitFor();

    await writesLong("the conversation");

    // Pause becomes Resume in its place and keeps the focus, and back. Stop asks first, and Escape closes the question.
    await pause.click();
    await main.getByText("Nothing happens until you resume it.").waitFor();
    await t.waitFor(focused(resume), { message: "the focus after Pause" });
    t.assert.deepEqual(await t.query('SELECT status FROM reminder WHERE id=$1', [goalId]), [{ status: "paused" }]);
    await resume.click();
    await pause.waitFor();
    await t.waitFor(focused(pause), { message: "the focus after Resume" });
    await main.getByRole("button", { name: "Stop goal" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText(`Stop “${PLAN.title}”?`).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    t.assert.deepEqual(await t.query('SELECT status FROM reminder WHERE id=$1', [goalId]), [{ status: "active" }]);

    // Everyone in the team, after one question that says what they get. And back.
    const teammate = await visitorPage(t, bob, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" }), readable = new Map();
    await talks(teammate, () => null, { all: readable, viewer: { memberId: members.get(bob) } });
    await teammate.goto(`${web.url}/goals/${goalId}`);
    await teammate.getByText("Goal not found").waitFor({ timeout: 60_000 });
    await facts.getByRole("radio", { name: /Whole team/ }).click();
    await dialog.getByText("Everyone in your team can read the whole conversation and its files").waitFor();
    await dialog.getByText("Before a check uses an account of yours that you have not approved for this goal, Setall asks you once.").waitFor();
    t.assert.equal(await page.locator("aside input[value=personal]").isChecked(), true, "nothing changes before the answer");
    await t.screenshot(page, "share", { caption: "Sharing says that the team reads the whole conversation.", fullPage: false });
    await dialog.getByRole("button", { name: "Show it to the team" }).click();
    await t.waitFor(async () => facts.getByRole("radio", { name: /Whole team/ }).isChecked(), { message: "the goal to be shared" });
    await board(goalId, { waitingFor: "Is 40 minutes fine?", waitingSince: hours(-1) });
    // Waka said that in none of its messages, so it stands at the end as one, also after a reload.
    await page.reload();
    await chat.getByText("Is 40 minutes fine?").waitFor({ timeout: 30_000 });
    t.assert.match((await column(page)).at(-1), /^Is 40 minutes fine\?/);
    // What the member writes and the reply stand under it. It is the last again once the page has read that the goal still waits.
    const asking = async () => (await column(page)).map((text) => /^(Is 40|Let me|Noted: Let me)/.exec(text)?.[0]).filter(Boolean).join();
    let reply, readOn;
    thinking = new Promise((resolve) => { reply = resolve; });
    const reading = new Promise((resolve) => { readOn = resolve; }), address = `**/api/orgs/*/goals/${goalId}`;
    await page.route(address, async (route) => { await reading; await route.continue(); });
    await box.fill("Let me think");
    await box.press("Enter");
    await t.waitFor(async () => await asking() === "Is 40,Let me", { message: "the words under the question" });
    reply();
    await t.waitFor(async () => await asking() === "Is 40,Let me,Noted: Let me", { message: "the reply under the question" });
    readOn();
    await t.waitFor(async () => await asking() === "Let me,Noted: Let me,Is 40", { message: "the question under the reply" });
    await page.unroute(address);
    // The same words from an earlier wait do not count as asked.
    await board(goalId, { waitingFor: "Noted: Let me think", waitingSince: hours(0.1) });
    await page.reload();
    await t.waitFor(async () => await asking() === "Let me,Noted: Let me,Noted: Let me", { message: "the question asked again" });
    // Nor is it said twice when Waka asked in its own words.
    await board(goalId, { waitingFor: "Is 40 minutes fine?", waitingSince: hours(0) });
    await box.fill("Let me ask: Saturday or Sunday?");
    await box.press("Enter");
    await t.waitFor(async () => await asking() === "Let me,Noted: Let me,Let me,Noted: Let me", { message: "one question, in Setall's words" });
    await page.reload();
    await chat.getByText("Noted: Let me ask").waitFor({ timeout: 30_000 });
    t.assert.equal(await asking(), "Let me,Noted: Let me,Let me,Noted: Let me");
    await board(goalId, { waitingFor: "Is 40 minutes fine?", waitingSince: hours(-1) });
    await teammate.goto(web.url + "/goals");
    const shared = teammate.getByRole("region", { name: "Team" }).getByRole("link", { name: new RegExp(PLAN.title) });
    await shared.waitFor({ timeout: 30_000 });
    await shared.getByText(/^Ada · /).waitFor();
    t.assert.equal(await goalsLink(teammate).getByLabel(/waiting for you/).count(), 0, "it waits for its owner only");
    readable.set(conversation, { ...talk, shared: true, messages: talk.messages.map((message) => message.role === "user" && !message.by ? { ...message, by: { memberId: members.get(ada), name: "Ada" } } : message) });
    await shared.click();
    const other = teammate.getByRole("main"), told = teammate.getByRole("log");
    await other.getByText("Ada’s goal").waitFor({ timeout: 30_000 });
    for (const text of ["Weekdays are better", "Interview 5 booked", "Noted: Let me ask: Saturday or Sunday?"]) await told.getByText(text).last().waitFor();
    const plan = teammate.getByRole("complementary", { name: "Plan and credits" });
    for (const text of ["Continues when Ada decides", PLAN.doneWhen, "They read everything here but can’t write."]) await plan.getByText(text).waitFor();
    t.assert.equal(await other.getByText("Waiting for an answer", { exact: true }).filter({ visible: true }).count(), 2, "the badge and what a screen reader hears");
    await other.getByText("To write here, ask Ada to add you.", { exact: true }).waitFor();
    t.assert.equal(await other.getByRole("textbox").or(other.getByRole("radio")).count(), 0);
    t.assert.equal(await other.getByText(/You can give it too|reads what you write/).count(), 0, "nobody asks them for the answer");
    t.assert.deepEqual([...new Set(await other.locator("button:enabled:visible").evaluateAll((all) => all.map((button) => button.ariaLabel ?? button.innerText)))].sort(), ["Copy"], "a member controls nothing on it");
    await looks(t, teammate, "team-goal", "A teammate reads the whole goal and cannot write.");
    await board(goalId, { waitingFor: null, waitingSince: null });
    await facts.getByRole("radio", { name: /Only me/ }).click();
    await t.waitFor(async () => (await t.query("SELECT visibility FROM reminder WHERE id=$1", [goalId]))[0].visibility === "personal", { message: "the goal to be private again" });
    await teammate.reload();
    await teammate.getByText("Goal not found").waitFor({ timeout: 30_000 });

    // At its cap the goal stops, says so where the conversation ends, and goes on with a higher one.
    const capOut = chat.locator("[data-chat-end]").getByText("2,500 credits used, so it stops here");
    await spend(goalId, 2_500);
    // The start of this goal is on record, so its page also says what the member's own messages cost.
    await t.query("INSERT INTO chat_state_cache (key_prefix,cache_key,value) VALUES ('openwaka:goal-start',$1,'{\"turns\":[],\"earlier\":[]}')", [goalId]);
    const own = randomUUID();
    await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd") SELECT x.id,r."organizationId",r."chatId",x.role,'[]',x.status,$1,x.cost
      FROM reminder r, (VALUES ($1,'user',NULL,NULL::int), ($2,'assistant','done',$3::int)) AS x(id,role,status,cost) WHERE r.id=$4`, ["eve-" + own, "eve-charge-" + own, 47 * CREDIT, goalId]);
    await t.query("UPDATE reminder SET status='paused', \"nextRunAt\"=NULL WHERE id=$1", [goalId]);
    await page.reload();
    await capOut.waitFor({ timeout: 30_000 });
    const raise = main.getByRole("textbox", { name: "Credit cap" });
    t.assert.equal(await raise.inputValue(), "3,400");
    t.assert.deepEqual(await main.locator("header").getByText(/^(Paused|Out of credits)$/).filter({ visible: true }).allInnerTexts(), ["Out of credits", "Out of credits"], "the badge and what a screen reader hears");
    await raise.fill("2500");
    await main.getByRole("button", { name: "Raise cap and continue" }).click();
    await main.getByText("Enter a whole number above 2,500.").waitFor();
    await t.screenshot(page, "cap-reached", { caption: "The cap is raised right where the goal stopped." });
    // A card the member asked for is not a check's, so it is answered while the goal rests.
    await box.fill("Raise the cap to 5,000");
    await box.press("Enter");
    await choices.first().waitFor();
    t.assert.equal(await choices.count(), 2);
    t.assert.equal(await resume.count(), 0, "without credits it cannot be resumed");
    await main.getByRole("button", { name: "Deny", exact: true }).click();
    await main.getByText("The cap stays as it is.").waitFor();
    await settled("Change this goal’s credit cap?", "declined").waitFor();
    await capOut.waitFor();
    await raise.fill("4000");
    await raise.press("Enter");
    await facts.getByText("2,500 / 4,000").waitFor();
    await facts.getByText("Checks left: about 3").waitFor();
    await facts.getByText("Work after approval also uses credits.", { exact: true }).waitFor();
    await facts.getByText(/^Your chat with Setall, outside the cap\s*47$/).waitFor();
    await t.screenshot(page, "goal-credits", { caption: "What the cap covers, the checks that still fit, and the talk beside it." });
    await capOut.waitFor({ state: "detached" });
    t.assert.deepEqual(await t.query('SELECT status,"capMicros"::int8::text AS cap FROM reminder WHERE id=$1', [goalId]), [{ status: "active", cap: String(4000 * CREDIT) }]);

    // Their own card can be answered while the goal is paused.
    await box.fill("Raise the cap to 5,000");
    await box.press("Enter");
    await choices.first().waitFor();
    await pause.click();
    await resume.waitFor();
    t.assert.equal(await choices.count(), 2);
    await resume.click();
    await pause.waitFor();
    await main.getByRole("button", { name: "Deny", exact: true }).click();
    await choices.first().waitFor({ state: "detached" });

    // "Approve" can be typed too. While the goal is paused it is only a message, and the page claims no approval.
    for (const [status, outcome] of [["active", "approved"], ["paused", "expired"]]) {
      talk.messages.push({ id: "reply::session:invite", role: "assistant", metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text: approval("invite", ["Invite two more cafés?"]) }] });
      await setStatus(status);
      talk.paused = status === "paused";
      await page.reload();
      await main.getByText(/Invite two more cafés\?$/).first().waitFor({ timeout: 30_000 });
      await box.or(page.locator("textarea[name=message]")).first().fill("Approve");
      await page.keyboard.press("Enter");
      await main.getByText("Noted: Approve").waitFor();
      await settled("Invite two more cafés?", outcome).waitFor();
      t.assert.equal(sent.at(-1).metadata.open, "invite");
      talk.messages.splice(-3);
    }
    talk.paused = false;

    // Cards that were left open close with the goal, however it ends.
    const decide = main.getByRole("button", { name: /^(Approve|Deny|Send selected)/ });
    for (const [title, text] of [
      ["Move the interview", approval("late", ["Move the interview?", "To: tess@harbor.example"])],
      ["Send 2 emails", batch("batch", "Send 2 emails?", ["To: tess@harbor.example", "To: noor@harbor.example"])],
    ]) {
      talk.messages.push({ id: "reply::session:late", role: "assistant", metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text }] });
      for (const status of ["active", "paused", "cancelled"]) {
        await setStatus(status);
        await page.reload();
        await main.getByText(title).first().waitFor({ timeout: 30_000 });
        const open = await decide.count();
        t.assert.ok(status === "active" ? open >= 2 : open === 0, `${title}, ${status}: ${open} buttons to decide`);
        await t.screenshot(page, `card-${status}`, { caption: `A check’s card while the goal is ${status}.`, fullPage: false });
      }
      talk.messages.pop();
    }

    // Done: the result is Waka's last message, with the line that says so under it, and nothing is left to control.
    const result = "Ten interviews are booked.\n\n| When | Who |\n| --- | --- |\n| December 29, 10:00 | Tess |\n| January 9, 14:00 | Robin |";
    await board(goalId, { result, plan: PLAN.steps.slice(0, 3).map((step) => ({ step, done: true })), log: [...log, { at: new Date().toISOString(), text: result }] });
    await t.query("UPDATE reminder SET status='completed', \"nextRunAt\"=NULL, \"updatedAt\"=now() WHERE id=$1", [goalId]);
    await page.reload();
    await chat.getByText("Ten interviews are booked.").waitFor({ timeout: 30_000 });
    await main.getByRole("cell", { name: "Robin" }).waitFor();
    await main.getByText(/Finished .*, 2,500 credits used/).waitFor();
    const afterEnd = main.getByRole("textbox", { name: "Ask about this goal. It won’t start again.", exact: true });
    for (const name of ["Pause", "Stop goal", "Resume", "Change cap"]) t.assert.equal(await main.getByRole("button", { name, exact: true }).count(), 0, name);
    t.assert.equal(await afterEnd.count(), 1, "one can still ask about it");
    t.assert.equal(await chat.getByRole("table").count(), 1, "a missing reply leaves the full result");
    await t.screenshot(page, "done", { caption: "The result ends the conversation of a goal that is done." });
    // A brief acknowledgement or an interrupted reply cannot take the place of the saved result.
    for (const text of ["Done.", "Ten interviews are"]) {
      talk.messages.push({ id: "reply:owner:turn", role: "assistant", metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text }] });
      await page.reload();
      await chat.getByText(text, { exact: true }).waitFor({ timeout: 30_000 });
      await chat.getByRole("cell", { name: "Robin" }).waitFor();
      talk.messages.pop();
    }
    // What is said after the end stays in sight, also after a reload.
    await afterEnd.fill("Who comes first?");
    await afterEnd.press("Enter");
    const said = main.getByText("Noted: Who comes first?");
    await said.waitFor();
    await page.reload();
    await said.waitFor({ timeout: 30_000 });
    const inOrder = async () => (await column(page)).map((text) => /^(Ten interviews are booked|Finished|Who comes first|Noted: Who)/.exec(text)?.[0]).filter(Boolean);
    const whole = ["Ten interviews are booked", "Finished", "Who comes first", "Noted: Who"];
    t.assert.deepEqual(await inOrder(), whole);
    // The check that finished has posted the result itself, not always word for word, so it stands there once.
    talk.messages.splice(-2, 0, { id: "reply::session:9:result", role: "assistant", metadata: { at: new Date(Date.parse(talk.messages.at(-2).metadata.at) - 1).toISOString() }, parts: [{ type: "text", text: result.replace("Robin", "Robin, Harbor") }] });
    await page.reload();
    await said.waitFor({ timeout: 30_000 });
    t.assert.deepEqual(await inOrder(), whole);
    await t.waitFor(atEnd, { message: "the page to open at its end" });
    await t.screenshot(page, "done-asked", { caption: "A question about a goal that is done, below its result.", fullPage: false });
    await writesLong("a goal that is done");

    // A new goal is another talk. Starting over drops it, unless it is taken back.
    await page.goto(web.url + "/goals");
    await main.getByRole("link", { name: "New goal" }).click();
    await ask.fill("Hire a support person");
    await create.click();
    const noted = main.getByText("Noted: Hire a support person"), startOver = main.getByRole("button", { name: "Start over" });
    await noted.waitFor();
    const hiring = [...conversations.all.values()].at(-1);
    await startOver.click();
    await ask.waitFor();
    t.assert.equal(await ask.inputValue(), "");
    t.assert.equal(await noted.count(), 0);
    await page.getByText("Started over").waitFor();
    await t.screenshot(page, "started-over", { caption: "Starting over can be taken back.", fullPage: false });
    await page.getByRole("button", { name: "Undo" }).click();
    await noted.waitFor();
    await page.reload();
    await noted.waitFor({ timeout: 30_000 });
    t.assert.equal(hiring.dropped, undefined);
    await startOver.click();
    await ask.waitFor();
    await t.waitFor(() => hiring.dropped, { message: "the talk to end once nobody took it back" });

    // A typed "Approve" takes the cap on the card with it. Back leads to a goal that started on the page of a new one too.
    await ask.fill("Compare office suppliers");
    await create.click();
    await card.getByRole("heading", { name: "Compare office suppliers" }).waitFor({ timeout: 30_000 });
    // In a talk that was dropped in another tab, the plan takes no answer and says so.
    const suppliers = [...conversations.all.values()].at(-1);
    suppliers.dropped = true;
    await card.getByRole("button", { name: "Approve and start" }).click();
    await page.getByText("This just changed. Refresh the page and try again.").waitFor();
    await card.getByRole("button", { name: "Approve and start" }).waitFor();
    delete suppliers.dropped;
    await cap.fill("1200");
    await page.locator("textarea[name=message]").fill("Approve");
    await page.keyboard.press("Enter");
    await facts.getByText("0 / 1,200").waitFor({ timeout: 30_000 });
    t.assert.deepEqual(sent.at(-1).metadata, { goalCap: "1200", answer: { interactionId: "later", optionId: "o0" } });
    await awayAndBack(new URL(page.url()).pathname.split("/").at(-1));

    // A goal that did not start leaves a talk that can be dropped.
    starts = false;
    await goalsLink(page).click();
    await main.getByRole("link", { name: "New goal" }).click();
    await ask.fill("Compare gyms");
    await create.click();
    await card.getByRole("heading", { name: "Compare gyms" }).waitFor({ timeout: 30_000 });
    await card.getByRole("button", { name: "Approve and start" }).click();
    await main.getByText("The goal did not start.").waitFor();
    await startOver.click();
    await ask.waitFor();
    starts = true;

    // Whoever leaves while the goal starts stays on the page they went to.
    await goalsLink(page).click();
    await main.getByRole("link", { name: "New goal" }).click();
    await ask.fill("Compare phone plans");
    await create.click();
    let arrive;
    late = new Promise((resolve) => { arrive = resolve; });
    const read = (request) => request.method() === "GET" && request.url().includes("/eve/v1/web?conversation=");
    await card.getByRole("heading", { name: "Compare phone plans" }).waitFor({ timeout: 30_000 });
    const [asked] = await Promise.all([page.waitForRequest(read), card.getByRole("button", { name: "Approve and start" }).click()]);
    t.assert.equal(await startOver.count(), 0, "an approved goal cannot be dropped as a talk");
    await nav(page).filter({ hasText: /^Chat$/ }).click();
    await page.waitForURL("**/chat");
    await box.waitFor({ timeout: 30_000 });
    arrive();
    await (await asked.response()).finished();
    await page.waitForTimeout(300);
    t.assert.equal(new URL(page.url()).pathname, "/chat");

    // Each fact is counted, without a word of the goal.
    await event("waka_goal_draft_opened", { resumed: false });
    await event("waka_goal_draft_opened", { resumed: true });
    await event("waka_goal_draft_started");
    await event("waka_goal_plan_decided", { decision: "approved", cap_changed: true, surface: "goal" });
    await event("waka_goal_answered", { kind: "question", method: "button", by: "owner" });
    await event("waka_goal_answered", { kind: "approval", method: "button", by: "owner" });
    await event("waka_goal_changed", { action: "visibility" });
    t.assert.doesNotMatch(JSON.stringify(t.posthog.events.filter((item) => item.event.startsWith("waka_goal"))), /café|Robin|harbor|Saturday|Weekdays/);
    for (const each of [page, teammate]) t.assert.deepEqual(each.errors.filter((error) => !error.includes("404")), []);
  } finally {
    await close();
  }
}, { timeout: 420_000, billing: true });

test("goals: plan cards say which accounts checks use", async (t) => {
  const { ada, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  try {
    const en = { title: "Book ten café interviews", cap: 3000, doneWhen: "Ten interviews have a confirmed time", steps: ["Pick 30 cafés", "Write the invitation", "Invite in batches"] };
    const zh = { title: "约十场咖啡馆访谈", cap: 3000, doneWhen: "十场访谈都定好时间", steps: ["选出 30 家咖啡馆", "写邀请信", "分批邀请"], words: ["开始这个目标？", "积分上限", "完成条件", "计划"] };
    const cards = [
      ["en", "private", en, ["Automatic checks can use your own accounts and team accounts."]],
      ["en", "team", en, ["Automatic checks can use team accounts, but your own accounts only if they are listed here or you approve them later.",
        "The whole team can read this goal: its conversation, files and everything I find for it."]],
      // A card from before keeps its own words.
      ["en", "earlier", en, ["Automatic checks can only use accounts approved for this goal."]],
      ["zh", "private", zh, ["自动检查可以使用你自己的账号和团队账号。"]],
      ["zh", "team", zh, ["自动检查可以使用团队账号。你自己的账号，只有列在这里或之后经你批准的才会使用。", "全团队都能看到这个目标的完整对话、文件，和我为它查到的所有内容。"]],
    ];
    const all = new Map(), at = new Date().toISOString();
    for (const [i, [locale, kind, plan, notice]] of cards.entries()) {
      const conversation = "goal-" + String(i).repeat(32);
      all.set(conversation, { messages: [{ id: "m1", role: "user", metadata: { at }, parts: [{ type: "text", text: plan.title }] },
        { id: "reply:m1:1", role: "assistant", metadata: { at }, parts: [{ type: "text", text: planCard("plan-" + i, { ...plan, notice }) }] }] });
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC", locale });
      await talks(page, () => null, { all });
      await page.goto(`${web.url}/goals/new?talk=${conversation}`);
      const card = page.locator("[data-slot=goal-plan-card][data-open]");
      await card.getByRole("heading", { name: plan.title }).waitFor({ timeout: 90_000 });
      await card.getByText(notice[0], { exact: true }).waitFor();
      t.assert.equal(await card.locator("dl").getByRole("listitem").count(), 0, "no account is listed");
      await looks(t, page, `plan-card-${kind}-${locale}`, "The plan card of a goal with no account listed: " + kind);
      await page.close();
    }
  } finally {
    await close();
  }
}, { timeout: 240_000, billing: true });

test("goals: people the owner chose", async (t) => {
  const { ada, bob, team, members, seed, board, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  try {
    const cleo = await t.member(ada, team, "Cleo");
    const [{ id: cleoId }] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, cleo.userId]);
    const by = { ada: { memberId: members.get(ada), name: "Ada" }, bob: { memberId: members.get(bob), name: "Bob" }, cleo: { memberId: cleoId, name: "Cleo" } };
    const conversation = "goal-" + "p".repeat(32), title = "Book ten café interviews";
    const goal = await seed(ada, {
      title, conversation, cap: 3000, spent: 400, next: hours(20), visibility: "personal",
      board: { doneWhen: "Ten interviews have a confirmed time", progress: "6 of 10 interviews booked", plan: [{ step: "Pick 30 cafés", done: true }, { step: "Invite in batches", done: false }] },
    });
    const all = new Map(), sent = [];
    const now = () => new Date().toISOString();
    const talk = { goalId: goal, shared: true, messages: [
      { id: "m1", role: "user", by: by.ada, metadata: { at: now() }, parts: [{ type: "text", text: "Weekdays only, please" }] },
      { id: "reply:m1:1", role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text: "Understood. I only offer weekdays." }] },
    ] };
    all.set(conversation, talk);
    let decided = Promise.resolve(), refuse = false;
    const setStatus = (status) => t.query("UPDATE reminder SET status=$2 WHERE id=$1", [goal, status]);
    const answer = (who) => async ({ said, metadata }) => {
      sent.push({ who, said, metadata });
      if (refuse) {
        await setStatus("paused");
        return null;
      }
      if (who !== "ada") await decided;
      if (said === "Robin prefers mornings") return "";
      if (metadata?.open === "who") {
        await mail();
        return "";
      }
      if (metadata?.open === "room") await board(goal, { waitingFor: null, waitingSince: null });
      return `Noted for ${who}: ${said.replace(/^\[.*?\] /, "")}`;
    };
    const open = async (user, who) => {
      const page = await visitorPage(t, user, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
      await talks(page, answer(who), { all, viewer: by[who] });
      return { page, main: page.getByRole("main"), facts: page.getByRole("complementary", { name: "Plan and credits" }), box: page.getByRole("textbox", { name: "Message Setall" }) };
    };
    const people = async () => (await t.query('SELECT "memberId" FROM chat_participant p JOIN reminder r ON r."chatId"=p."chatId" WHERE r.id=$1 ORDER BY 1', [goal])).map((row) => row.memberId);
    const visibility = async () => (await t.query("SELECT visibility FROM reminder WHERE id=$1", [goal]))[0].visibility;
    const focused = (locator) => locator.evaluate((element) => element === document.activeElement);

    const owner = await open(ada, "ada"), guest = await open(bob, "bob");
    await guest.page.goto(`${web.url}/goals/${goal}`);
    await guest.page.getByText("Goal not found").waitFor({ timeout: 90_000 });

    // The owner picks someone with the keyboard. The dialog says what they will read, and nothing changes before Share.
    await owner.page.goto(`${web.url}/goals/${goal}`);
    const see = (name) => owner.facts.getByRole("group", { name: "Who can see it" }).getByRole("radio", { name });
    await see(/^Only me/).waitFor({ timeout: 90_000 });
    t.assert.equal(await see(/./).count(), 3);
    t.assert.equal(await see(/^Only me/).isChecked(), true);
    await owner.main.getByText("Weekdays only, please").waitFor();
    t.assert.equal(await owner.main.getByText("Ada", { exact: true }).count(), 0, "one’s own words carry no name");
    await see(/^Only me/).focus();
    await owner.page.keyboard.press("ArrowDown");
    const dialog = owner.page.getByRole("dialog", { name: "Choose who can read everything" });
    await dialog.getByText("They get an email with a link. They can read the whole conversation, including anything Setall read from your accounts and files. They also see what automatic checks find from then on. Before a check uses an account of yours that you have not approved for this goal, Setall asks you once.").waitFor();
    t.assert.equal(await owner.page.locator("aside input[value=personal]").isChecked(), true, "nothing changes before Share");
    const search = dialog.getByRole("searchbox", { name: "Search teammates" });
    const share = dialog.getByRole("button", { name: "Share" });
    await search.waitFor();
    t.assert.equal(await focused(search), true, "the dialog begins with the search");
    t.assert.deepEqual(await dialog.getByRole("checkbox").evaluateAll((boxes) => boxes.map((box) => box.closest("label").innerText.split("\n").filter((line) => line.length > 1)[0])), ["Bob", "Cleo"], "the owner is not in the list");
    t.assert.equal(await share.isDisabled(), true);
    await owner.page.keyboard.type("bo");
    await dialog.getByRole("checkbox", { name: /Cleo/ }).waitFor({ state: "detached" });
    await owner.page.keyboard.press("Tab");
    t.assert.equal(await focused(dialog.getByRole("checkbox", { name: /Bob/ })), true);
    await owner.page.keyboard.press("Space");
    await dialog.getByRole("status").getByText("1/20 selected").waitFor();
    await t.screenshot(owner.page, "people-dialog", { caption: "The owner chooses who can read everything.", fullPage: false });
    await search.focus();
    await owner.page.keyboard.press("Enter");
    t.assert.equal(await dialog.count(), 1, "Enter in the search shares nothing");
    await share.click();
    await dialog.waitFor({ state: "detached" });
    t.assert.deepEqual(await people(), [by.bob.memberId]);
    t.assert.equal(await see(/^People I choose/).isChecked(), true);
    await owner.facts.getByText(/^Bob\s*Change$/).waitFor();
    t.assert.equal(await visibility(), "personal");
    await t.screenshot(owner.page, "people-chosen", { caption: "The chosen people stand under the choice." });

    // The added person finds the goal in a group of its own. It never waits for them.
    await board(goal, { waitingFor: "Is 40 minutes fine?", waitingSince: hours(-1) });
    await guest.page.goto(web.url + "/goals");
    const row = guest.page.getByRole("region", { name: "Shared with me" }).getByRole("link", { name: new RegExp(title) });
    await row.getByText(/^Ada · /).waitFor({ timeout: 30_000 });
    await guest.page.getByRole("heading", { name: "Goals", level: 1 }).waitFor();
    await guest.page.getByText("1 goal in progress", { exact: true }).waitFor();
    t.assert.equal(await goalsLink(guest.page).getByLabel(/waiting for you/).count(), 0, "it waits for its owner only");
    await t.screenshot(guest.page, "people-list", { caption: "A goal someone shared with the member." });
    await board(goal, { waitingFor: null, waitingSince: null });
    await row.click();

    // They see the same conversation, plan and credits, and control nothing but their own words.
    await guest.main.getByText("Understood. I only offer weekdays.").waitFor({ timeout: 30_000 });
    await guest.main.getByText("Ada’s goal").waitFor();
    await guest.main.getByText("Ada", { exact: true }).waitFor();
    await guest.facts.getByText("Ten interviews have a confirmed time").waitFor();
    await guest.facts.getByText("400 / 3,000").waitFor();
    await guest.facts.getByText("Ada and Bob").waitFor();
    for (const name of ["Pause", "Stop goal", "Change cap", "Change"]) t.assert.equal(await guest.main.getByRole("button", { name, exact: true }).count(), 0, name);
    t.assert.equal(await guest.main.getByRole("radio").count(), 0);
    await guest.box.fill("I can call two of them");
    await guest.box.press("Enter");
    await guest.main.getByText("Noted for bob: I can call two of them").waitFor();
    await guest.box.fill("On Tuesday");
    await guest.box.press("Enter");
    await guest.main.getByText("Noted for bob: On Tuesday").waitFor();
    t.assert.equal(sent.at(-1).metadata, undefined);
    await t.screenshot(guest.page, "people-guest", { caption: "The goal as an added person sees it." });

    // Names stand above what others wrote, once for lines in a row. Their words are on the left, one’s own on the right.
    talk.messages.push(...[[by.cleo, "I know the owner of Café Nord"], [by.cleo, "She is back on Monday"], [by.bob, "Then I call her on Monday"]].map(([who, text], i) => (
      { id: "c" + i, role: "user", by: who, metadata: { at: now() }, parts: [{ type: "text", text }] })));
    await owner.page.reload();
    await owner.main.getByText("Then I call her on Monday").waitFor({ timeout: 30_000 });
    const names = () => owner.page.getByRole("log").evaluate((log) => [...log.querySelectorAll("p")].filter((p) => ["Ada", "Bob", "Cleo"].includes(p.textContent)).map((p) => p.textContent + (p.getBoundingClientRect().width > 2 ? "" : " hidden")));
    t.assert.deepEqual(await names(), ["Bob", "Bob", "Cleo", "Cleo hidden", "Bob"], "the name again for a screen reader only");
    const left = (page, text) => page.getByRole("log").getByText(text, { exact: true }).evaluate((element) => element.getBoundingClientRect().left - element.closest("[role=log] > div > div").getBoundingClientRect().left);
    t.assert.ok(await left(owner.page, "On Tuesday") < 100, "someone else’s words begin on the left");
    t.assert.ok(await left(owner.page, "Weekdays only, please") > 300, "one’s own words stay on the right");
    await t.screenshot(owner.page, "people-conversation", { caption: "Three people write in one conversation.", fullPage: false });

    // Without the owner a colleague can answer what a check asks. The choices are words, and the goal goes on.
    const check = (id, text) => talk.messages.push({ id: "reply::session:" + id, role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text }] });
    const said = (text) => guest.page.getByRole("log").getByText(text, { exact: true });
    const waits = guest.main.getByText("Waiting for Ada. Setall reads your messages after that.");
    const mayAnswer = guest.main.getByText("Setall is waiting for an answer. You can give it too.");
    check("room", question("room", "Which day suits Café Nord?", ["Monday", "Friday"]));
    await board(goal, { waitingFor: "Which day suits Café Nord?", waitingSince: hours(-1) });
    await guest.page.reload();
    await said("Which day suits Café Nord?").waitFor({ timeout: 30_000 });
    await mayAnswer.waitFor();
    t.assert.deepEqual(await guest.main.getByRole("log").getByRole("listitem").allInnerTexts(), ["Monday", "Friday"]);
    t.assert.equal(await guest.main.getByRole("button", { name: /^(Monday|Friday)$/ }).count(), 0);
    await guest.facts.getByText("Continues with an answer").waitFor();
    await t.screenshot(guest.page, "people-guest-question", { caption: "A question from a check, which an added person can answer.", fullPage: false });
    await guest.box.fill("Friday");
    await guest.box.press("Enter");
    await guest.main.getByText("Noted for bob: Friday").waitFor();
    t.assert.deepEqual(sent.at(-1), { who: "bob", said: "Friday", metadata: { open: "room" } }, "an answer names its question, whoever gives it");
    await mayAnswer.waitFor({ state: "detached" });
    await t.waitFor(() => t.posthog.events.some(({ event, properties }) => event === "waka_goal_answered" && properties.by === "participant" && properties.kind === "question" && properties.method === "message"), { message: "the answer to be counted" });
    await owner.page.reload();
    await owner.main.getByText("Noted for bob: Friday").waitFor({ timeout: 30_000 });
    t.assert.deepEqual((await names()).slice(-2), ["Bob", "Bob"], "the answer stands under who gave it");

    // What Waka asks back while a check waits, a colleague or the owner, leaves that question open to everyone.
    await board(goal, { waitingFor: "Which hours suit Café Nord?", waitingSince: hours(-1) });
    await guest.page.reload();
    await said("Which hours suit Café Nord?").waitFor({ timeout: 30_000 });
    await guest.box.fill("Before or after lunch?");
    await guest.box.press("Enter");
    await said("Noted for bob: Before or after lunch?").waitFor();
    await said("Which hours suit Café Nord?").waitFor({ state: "detached" });
    await mayAnswer.waitFor();
    talk.messages.push({ id: "m8", role: "user", by: by.ada, metadata: { at: now() }, parts: [{ type: "text", text: "I will ask them" }] },
      { id: "reply:m8:1", role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text: "Good. Anything else?" }] });
    await guest.page.reload();
    await said("Good. Anything else?").waitFor({ timeout: 30_000 });
    await mayAnswer.waitFor();
    t.assert.equal(await waits.count() + await said("Which hours suit Café Nord?").count(), 0);

    // What Waka asks the owner in their own turn takes an answer from either of them.
    let release;
    talk.messages.push({ id: "m9", role: "user", by: by.ada, metadata: { at: now() }, parts: [{ type: "text", text: "Plan the next batch" }] },
      { id: "reply:m9:1", role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text: question("size", "How many cafés at once?", ["Five", "Ten"]) }] });
    await board(goal, { waitingFor: "How many cafés at once?", waitingSince: hours(-1) });
    await guest.page.reload();
    await said("How many cafés at once?").waitFor({ timeout: 30_000 });
    await mayAnswer.waitFor();
    t.assert.equal(await waits.count(), 0);
    t.assert.equal(await guest.main.getByRole("button", { name: /^(Five|Ten)$/ }).count(), 0);
    await owner.page.reload();
    await owner.main.getByRole("button", { name: "Ten", exact: true }).click({ timeout: 30_000 });
    await owner.main.getByText("Noted for ada: Ten").waitFor();
    talk.messages.push({ id: "m10", role: "user", by: by.ada, metadata: { at: now() }, parts: [{ type: "text", text: "Start with the letter" }] },
      { id: "reply:m10:1", role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text: "Send me the menu of Café Nord, please." }] });
    await board(goal, { waitingFor: "Send me the menu of Café Nord, please.", waitingSince: hours(-1) });
    await guest.page.reload();
    await said("Send me the menu of Café Nord, please.").waitFor({ timeout: 30_000 });
    await mayAnswer.waitFor();
    await t.screenshot(guest.page, "people-guest-owner-question", { caption: "A question from the owner’s own turn, which an added person can answer too.", fullPage: false });
    await guest.box.fill("It has soup");
    await guest.box.press("Enter");
    await guest.main.getByText("Noted for bob: It has soup").waitFor();

    // A batch card names its request too. Others read it.
    check("batch", batch("batch", "Send 2 emails?", ["To: robin@harbor.example", "To: tess@harbor.example"]));
    await board(goal, { waitingFor: "Send 2 emails?", approval: "Send 2 emails?", waitingSince: hours(-1) });
    await guest.page.reload();
    await guest.main.getByText("tess@harbor.example").first().waitFor({ timeout: 30_000 });
    t.assert.equal(await guest.main.getByText("Ada: Ten", { exact: true }).count(), 1, "who chose stands under the question");
    await waits.waitFor();
    t.assert.equal(await guest.main.getByRole("checkbox").count() + await guest.main.getByRole("button", { name: /^(Approve|Deny|Send selected)/ }).count(), 0);
    await owner.page.reload();
    await owner.main.getByText("tess@harbor.example").first().waitFor({ timeout: 30_000 });
    await owner.page.getByPlaceholder("Say what to change instead of approving").fill("Only Robin");
    await owner.page.keyboard.press("Enter");
    await owner.main.getByText("Noted for ada: Only Robin").waitFor();
    t.assert.deepEqual(sent.at(-1).metadata, { open: "batch" });
    await owner.main.getByText("tess@harbor.example").waitFor();
    t.assert.equal(await owner.main.getByText("Deny", { exact: true }).count(), 0, "a decided batch lists no choices");

    const presented = (user) => t.posthog.events.some((item) => item.event === "waka_approval_presented" && (item.distinct_id ?? item.properties.distinct_id) === user.userId);
    await t.waitFor(() => presented(ada), { message: "the card to be counted for its owner" });
    t.assert.equal(presented(bob), false, "a card nobody can answer there is not an approval that was offered");

    // While Waka waits for the owner the others read the card without its buttons, and what they write leaves it open.
    // This card follows their own answer, without a word in the reply.
    const mail = () => {
      check("mail", approval("mail", ["Send this email?", "To: mara@harbor.example", "Saturday works."]));
      return board(goal, { waitingFor: "Send this email?", approval: "Send this email?", waitingSince: hours(-1) });
    };
    check("who", question("who", "Who can come on Saturday?", ["Mara", "Tess"]));
    await board(goal, { waitingFor: "Who can come on Saturday?", approval: null, waitingSince: hours(-1) });
    await guest.page.reload();
    await mayAnswer.waitFor({ timeout: 30_000 });
    await guest.box.fill("Mara");
    await guest.box.press("Enter");
    await cardsIn(guest.page).filter({ hasText: "mara@harbor.example" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await guest.main.getByRole("alert").count(), 0);
    // Words that wait for the owner too keep the time they were sent, so past midnight they stand under the day before.
    const night = await open(bob, "bob");
    await night.page.clock.install();
    await night.page.goto(`${web.url}/goals/${goal}`);
    await night.box.fill("Robin prefers mornings", { timeout: 30_000 });
    await night.box.press("Enter");
    await night.main.getByText("Robin prefers mornings").waitFor();
    t.assert.equal(await night.main.getByText(DATE).count(), 0);
    await night.page.clock.fastForward("25:00:00");
    const sentOn = dateOf(talk.messages.at(-1).metadata.at);
    await t.waitFor(async () => await night.main.getByText("Robin prefers mornings").count() && (await night.page.getByRole("log").getByText(DATE).allInnerTexts()).join() === sentOn, { message: "the day the words were sent" });
    await night.page.close();
    talk.messages.pop();

    decided = new Promise((resolve) => { release = resolve; });
    await waits.waitFor();
    await guest.main.getByText("mara@harbor.example").waitFor();
    await guest.facts.getByText("Continues when Ada decides").waitFor();
    await guest.main.getByText("Waiting for an answer", { exact: true }).first().waitFor();
    const choices = (main) => main.getByRole("button", { name: /^(Approve|Deny)$/ });
    t.assert.equal(await choices(guest.main).count(), 0);
    t.assert.equal(await guest.box.getAttribute("placeholder"), "Message Setall", "the box offers no answer to the card");
    // What someone sends is in view, also below a card that fills the page.
    const size = guest.page.viewportSize();
    await guest.page.setViewportSize({ width: size.width, height: 400 });
    await guest.box.fill("Approve");
    await guest.box.press("Enter");
    await t.waitFor(() => sent.at(-1).said === "Approve", { message: "the message to be sent" });
    await t.waitFor(() => guest.main.getByText("Approve", { exact: true }).evaluate((element) => { const { top } = element.getBoundingClientRect(); return top > 100 && top < 300; }), { message: "the words just sent" });
    await guest.page.setViewportSize(size);
    t.assert.deepEqual([sent.at(-1).who, sent.at(-1).metadata], ["bob", undefined], "a colleague’s words name no card");
    await guest.main.getByText("Approve", { exact: true }).waitFor();
    await waits.waitFor();
    t.assert.equal(await guest.main.getByRole("button", { name: "Stop" }).count(), 0, "nothing of theirs runs yet");
    t.assert.equal(await guest.main.getByText(/approved/).count(), 0);
    await t.screenshot(guest.page, "people-guest-waiting", { caption: "Setall waits for the owner and reads the colleague’s words after that.", fullPage: false });
    await owner.page.reload();
    await cardsIn(owner.page).filter({ hasText: "mara@harbor.example" }).waitFor({ timeout: 30_000 });
    await owner.main.getByText("Approve", { exact: true }).first().waitFor();
    t.assert.equal(await choices(owner.main).count(), 2, "a colleague’s “Approve” leaves the card open");
    t.assert.equal(await owner.main.getByText("Bob", { exact: true }).last().isVisible(), true);
    await owner.page.getByPlaceholder("Say what to change instead of approving").fill("Not on Saturday");
    await owner.page.keyboard.press("Enter");
    await owner.main.getByText("Noted for ada: Not on Saturday").waitFor();
    t.assert.deepEqual(sent.at(-1), { who: "ada", said: "Not on Saturday", metadata: { open: "mail" } }, "the owner’s words name the card above the colleague’s");
    await owner.page.locator("[data-slot=chat-approval-card][data-outcome=expired]").filter({ hasText: "mara@harbor.example" }).waitFor();
    await board(goal, { waitingFor: null, approval: null, waitingSince: null });
    release();
    await guest.main.getByText("Noted for bob: Approve").waitFor();

    // Paused: nobody but the owner can write. Words that crossed the pause are kept.
    refuse = true;
    await guest.box.fill("One more thing");
    await guest.box.press("Enter");
    await guest.main.getByText("This goal is paused. You can write again when Ada resumes it.").waitFor();
    refuse = false;
    t.assert.equal(await guest.main.getByRole("textbox").count(), 0);
    t.assert.equal(await guest.main.getByRole("alert").count(), 0, "that is no error");
    await guest.main.getByText("One more thing").waitFor();
    t.assert.equal(await guest.main.getByRole("button", { name: "Resume" }).count(), 0);
    await t.screenshot(guest.page, "people-guest-paused", { caption: "A paused goal takes no messages from others.", fullPage: false });
    await setStatus("active");
    await guest.page.reload();
    await guest.box.waitFor({ timeout: 30_000 });

    // The whole team, while people are chosen: they stay, and their names too.
    const team_ = owner.page.getByRole("alertdialog");
    await owner.page.reload();
    await see(/^Whole team/).click({ timeout: 30_000 });
    await team_.getByRole("button", { name: "Show it to the team" }).click();
    await owner.facts.getByText(/^Bob can also write\.\s*Change$/).waitFor();
    t.assert.equal(await see(/^Whole team/).isChecked(), true);
    t.assert.deepEqual([await visibility(), await people()], ["org", [by.bob.memberId]]);
    await t.screenshot(owner.page, "people-and-team", { caption: "The whole team reads everything, and the chosen people can write.", fullPage: false });
    await owner.facts.getByRole("button", { name: "Change", exact: true }).click();
    await dialog.getByRole("checkbox", { name: /Cleo/ }).check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await owner.facts.getByText(/^Bob, Cleo can also/).waitFor();
    t.assert.equal(await visibility(), "org", "changing the people leaves the rest");

    // Back to only me asks once, by name. People go first. If the second change fails, the page shows what is true.
    const changes = [];
    let fail = "people", hold;
    await owner.page.route(`**/api/orgs/*/goals/${goal}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      // As slow as a real connection, so that the page has to keep the focus meanwhile.
      await (hold ?? new Promise((resolve) => setTimeout(resolve, 300)));
      const body = route.request().postDataJSON();
      changes.push(body);
      return body.action === fail ? route.fulfill({ status: 500, json: { error: "internal_error" } }) : route.continue();
    });
    await see(/^Only me/).click();
    await team_.getByText("Bob and Cleo will lose access to this chat right away. Published Docs keep their own list of readers, which you change in the Doc.").waitFor();
    await owner.page.keyboard.press("Escape");
    await team_.waitFor({ state: "detached" });
    t.assert.deepEqual(changes, []);
    t.assert.equal((await people()).length, 2);
    await see(/^Only me/).click();
    let answered;
    hold = new Promise((resolve) => { answered = resolve; });
    await team_.getByRole("button", { name: "Remove access" }).click();
    await owner.box.click();
    answered();
    await t.waitFor(() => changes.length === 1, { message: "the first request" });
    await owner.facts.locator("fieldset:not([aria-disabled])").waitFor();
    t.assert.equal(await focused(owner.box), true, "whoever went on to write keeps the focus");
    hold = undefined;
    t.assert.deepEqual([changes, await visibility(), (await people()).length], [[{ action: "people", memberIds: [] }], "org", 2], "a refused change is the last one");
    const refreshGuest = await holdGoalRefresh(guest.page, goal);
    [fail, changes.length] = ["visibility", 0];
    await see(/^Only me/).click();
    await team_.getByRole("button", { name: "Remove access" }).click();
    await t.waitFor(async () => !(await people()).length, { message: "the people to be removed" });
    await owner.facts.getByText(/can also write/).waitFor({ state: "detached" });
    t.assert.deepEqual(changes, [{ action: "people", memberIds: [] }, { action: "visibility", visibility: "personal" }]);
    t.assert.equal(await see(/^Whole team/).isChecked(), true, "the team still reads it");
    await t.waitFor(() => focused(see(/^Whole team/)), { message: "the focus after nobody is left" });

    // Whoever was removed still reads along with the team, and learns that with their next message.
    const refused = guest.main.getByRole("alert");
    talk.reader = by.bob.memberId;
    await guest.box.fill("Still here?");
    await guest.box.press("Enter");
    await refreshGuest();
    await guest.main.getByText("To write here, ask Ada to add you.").waitFor();
    delete talk.reader;
    t.assert.equal(await refused.count(), 0, "nothing went wrong with the message");
    t.assert.equal(await guest.box.count(), 0);
    await guest.main.getByText("Understood. I only offer weekdays.").waitFor();

    // Chosen people take the place of the whole team.
    [fail, changes.length] = [null, 0];
    await see(/^People I choose/).click();
    await dialog.getByRole("checkbox", { name: /Bob/ }).check();
    await share.click();
    await dialog.waitFor({ state: "detached" });
    t.assert.deepEqual(changes, [{ action: "people", memberIds: [by.bob.memberId] }, { action: "visibility", visibility: "personal" }]);
    t.assert.deepEqual([await visibility(), await people()], ["personal", [by.bob.memberId]]);

    // Removed while Waka works on their message, they find out when they stop it. A private goal is not there for them.
    talk.messages.push({ id: "b9", role: "user", by: by.bob, metadata: { at: now() }, parts: [{ type: "text", text: "Call the others too" }] });
    talk.running = "b9";
    await guest.page.reload();
    const stop = guest.main.getByRole("button", { name: "Stop" });
    await stop.waitFor({ timeout: 30_000 });
    const invite = (...memberIds) => t.api(ada, `/api/orgs/${team.id}/goals/${goal}`, { method: "PATCH", body: { action: "people", memberIds } });
    const gone = guest.page.getByText("Goal not found");
    await invite();
    [talk.removed, talk.quiet] = [by.bob.memberId, true];
    await stop.click();
    await Promise.race([gone.waitFor(), refused.waitFor()]);
    t.assert.equal(await refused.count(), 0, "nothing went wrong with Stop");
    delete talk.removed;
    delete talk.quiet;

    // Or while they only read along.
    await invite(by.bob.memberId);
    await guest.page.reload();
    await stop.waitFor({ timeout: 30_000 });
    await invite();
    talk.removed = by.bob.memberId;
    await gone.waitFor({ timeout: 15_000 });
    delete talk.running;
    delete talk.removed;

    // A finished goal can still be shared, with the team or with people. The others read it and cannot write.
    await setStatus("completed");
    await owner.page.reload();
    await see(/^Whole team/).click({ timeout: 30_000 });
    let arrive;
    hold = new Promise((resolve) => { arrive = resolve; });
    await team_.getByRole("button", { name: "Show it to the team" }).click();
    await owner.facts.locator("fieldset[aria-disabled]").waitFor();
    await see(/^People I choose/).dispatchEvent("click");
    arrive();
    await owner.facts.locator("fieldset:not([aria-disabled])").waitFor();
    t.assert.deepEqual([await visibility(), await dialog.count()], ["org", 0], "a second choice does not count while the first is on its way");
    await t.waitFor(() => focused(see(/^Whole team/)), { message: "the focus to stay on the choice" });
    await see(/^People I choose/).click();
    await dialog.getByText("They get an email with a link. They can read the whole conversation, including anything Setall read from your accounts and files.", { exact: true }).waitFor();
    await dialog.getByRole("checkbox", { name: /Bob/ }).check();
    await share.click();
    await owner.facts.getByText(/^Bob\s*Change$/).waitFor();
    t.assert.equal(await visibility(), "personal", "the chosen people take the place of the team");
    t.assert.deepEqual([await see(/./).count(), await see(/^People I choose/).isChecked()], [3, true]);
    // The link in the email opens in the goal's team, also when another one is open.
    await t.team(bob, "Copper Fox");
    await guest.page.goto(`${web.url}/goals/${goal}`);
    await gone.waitFor({ timeout: 30_000 });
    await guest.page.goto(`${web.url}/goals/${goal}?org=${team.id}`);
    await guest.main.getByText("This goal has ended, so you can’t write here anymore.").waitFor({ timeout: 30_000 });
    t.assert.equal(guest.page.url(), `${web.url}/goals/${goal}`);
    await guest.main.getByText(/Finished .*, 400 credits used/).waitFor();
    t.assert.equal(await guest.main.getByRole("textbox").count(), 0);
    await guest.facts.getByText("They read everything here.", { exact: true }).waitFor();
    await t.screenshot(guest.page, "people-guest-done", { caption: "A finished goal, as an added person sees it.", fullPage: false });
    await owner.facts.getByRole("button", { name: "Change", exact: true }).click();
    await dialog.getByRole("checkbox", { name: /Bob/ }).uncheck();
    await dialog.getByRole("button", { name: "Save" }).click();
    await team_.getByText("Bob will lose access to this chat right away.").waitFor();
    await team_.getByRole("button", { name: "Remove access" }).click();
    await t.waitFor(async () => !(await people()).length, { message: "Bob to be removed" });
    // While the team reads it, someone who is removed only stops writing.
    await invite(by.bob.memberId);
    await t.query("UPDATE reminder SET visibility='org' WHERE id=$1", [goal]);
    await setStatus("active");
    await owner.page.reload();
    await owner.facts.getByRole("button", { name: "Change", exact: true }).click({ timeout: 30_000 });
    await dialog.getByRole("checkbox", { name: /Bob/ }).uncheck();
    await dialog.getByRole("button", { name: "Save" }).click();
    await team_.getByText("Bob can no longer write here. The goal is open to the whole team, so they can still read it.").waitFor();
    await team_.getByRole("button", { name: "Remove access" }).click();
    await t.waitFor(async () => !(await people()).length, { message: "Bob to stop writing" });

    // Alone in the team there is nobody to choose, so the choice leads to the invitation.
    await t.query('DELETE FROM member WHERE "organizationId"=$1 AND id<>$2', [team.id, by.ada.memberId]);
    await owner.page.reload();
    await owner.facts.getByRole("link", { name: "Invite someone to your team first" }).click({ timeout: 30_000 });
    await owner.page.waitForURL("**/members");

    // The main chat is not a goal: its messages name no card.
    talk.shared = false;
    all.set("chat", { messages: [
      { id: "x1", role: "user", metadata: { at: now() }, parts: [{ type: "text", text: "Write to Robin" }] },
      { id: "reply:x1:1", role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text: approval("main", ["Send this email?", "To: robin@harbor.example"]) }] },
    ] });
    await owner.page.goto(web.url + "/chat");
    await choices(owner.main).first().waitFor({ timeout: 60_000 });
    await owner.box.fill("Make it shorter");
    await owner.box.press("Enter");
    await owner.main.getByText("Noted for ada: Make it shorter").waitFor();
    t.assert.equal(sent.at(-1).metadata, undefined);
    for (const { page } of [owner, guest]) t.assert.deepEqual(page.errors.filter((error) => !/40[49]|500/.test(error)), []);
  } finally {
    await close();
  }
}, { timeout: 240_000, billing: true });

test("goals: a goal handed over to a teammate", async (t) => {
  const { ada, bob, team, members, seed, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  try {
    const cleo = await t.member(ada, team, "Cleo");
    const [{ id: cleoId }] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, cleo.userId]);
    const conversation = "goal-" + "h".repeat(32), title = "Book ten café interviews";
    const start = (extra) => seed(ada, { title, conversation, cap: 3000, spent: 400, next: hours(20), visibility: "personal", board: {
      doneWhen: "Ten interviews have a confirmed time", progress: "6 of 10 interviews booked",
      plan: [{ step: "Pick 30 cafés", done: true }, { step: "Invite in batches", done: false }],
      log: [{ at: hours(-30), text: "30 cafés picked" }, { at: hours(-3), text: "6 of 10 interviews booked" }],
    }, ...extra });
    const goal = await start();
    const now = () => new Date().toISOString();
    const all = new Map([[conversation, { goalId: goal, shared: true, messages: [
      { id: "m1", role: "user", by: { memberId: members.get(ada), name: "Ada" }, metadata: { at: now() }, parts: [{ type: "text", text: "Weekdays only, please" }] },
      { id: "reply:m1:1", role: "assistant", metadata: { at: now() }, parts: [{ type: "text", text: "Understood. I only offer weekdays." }] },
    ] }]]);
    const open = async (user, memberId, options = {}) => {
      const page = await visitorPage(t, user, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC", ...options });
      await talks(page, async () => "Noted.", { all, viewer: { memberId } });
      return { page, main: page.getByRole("main"), facts: page.getByRole("complementary", { name: "Plan and credits" }) };
    };
    const rowOf = async (id) => (await t.query("SELECT to_jsonb(r)::text AS row FROM reminder r WHERE id=$1", [id]))[0].row;
    const goalsOf = (user) => t.query('SELECT id, "capMicros"::int AS cap, status FROM reminder WHERE "createdByUserId"=$1 AND "capMicros" IS NOT NULL ORDER BY "createdAt"', [user.userId]);
    const counted = (action, user) => t.waitFor(() => t.posthog.events.some(({ event, distinct_id, properties }) => event === "waka_goal_changed" && properties.action === action && distinct_id === user.userId), { message: `${action} to be counted` });
    const focused = (locator) => locator.evaluate((element) => element === document.activeElement);

    // Nobody is in the goal yet, so the dialog leads to the picker with its warning, and back.
    const owner = await open(ada, members.get(ada));
    await owner.page.goto(`${web.url}/goals/${goal}`);
    const handOver = owner.main.getByRole("button", { name: "Hand over", exact: true });
    await handOver.click({ timeout: 90_000 });
    const dialog = owner.page.getByRole("dialog", { name: "Hand over goal" });
    await dialog.getByText("The goal goes on until they accept. Then it ends here, and they continue in a new goal with their own accounts and any shared with them or the whole team.").waitFor();
    const send = dialog.getByRole("button", { name: "Hand over", exact: true });
    t.assert.deepEqual([await dialog.getByRole("radio").count(), await send.isDisabled()], [0, true]);
    await looks(t, owner.page, "handover-empty", "Nobody is in the goal yet, so the dialog leads to the picker.");
    await dialog.getByRole("button", { name: "Add a teammate" }).click();
    const picker = owner.page.getByRole("dialog", { name: "Choose who can read everything" });
    await picker.getByText(/They can read the whole conversation, including anything Setall read from your accounts and files/).waitFor();
    await picker.getByRole("checkbox", { name: /Bob/ }).check();
    await picker.getByRole("checkbox", { name: /Cleo/ }).check();
    await picker.getByRole("button", { name: "Share" }).click();
    await dialog.waitFor();
    const before = await rowOf(goal);
    await dialog.getByRole("radio", { name: "Bob" }).check();
    await looks(t, owner.page, "handover-dialog", "The owner picks one of the people in the goal.");
    await send.click();
    await owner.main.getByText("Offered to Bob.").waitFor();
    await dialog.waitFor({ state: "detached" });
    t.assert.equal(await handOver.count(), 0, "one offer at a time");
    t.assert.equal(await rowOf(goal), before, "an offer changes nothing about the goal");
    await counted("offer", ada);
    await looks(t, owner.page, "handover-offered", "The owner sees the offer and can take it back.");

    // Bob reads what changes. Someone else in the goal sees nothing of the offer.
    const taker = await open(bob, members.get(bob)), other = await open(cleo, cleoId);
    await taker.page.goto(`${web.url}/goals/${goal}`);
    const offer = taker.main.getByText("Ada wants to hand this goal over to you. You start with the plan, the progress and the remaining credits. From then on Setall uses your accounts and any shared or team accounts you can use, and you approve what it does. If an account is missing, connect it in Integrations first.");
    await offer.waitFor({ timeout: 90_000 });
    await looks(t, taker.page, "handover-asked", "The offered person reads what changes, and decides.");
    await other.page.goto(`${web.url}/goals/${goal}`);
    await other.main.getByText("Understood. I only offer weekdays.").waitFor({ timeout: 90_000 });
    t.assert.equal(await other.main.getByText(/hand this goal over|Offered to/).count(), 0);
    t.assert.equal(await other.main.getByRole("button", { name: /^(Accept|Hand over)$/ }).count(), 0);

    // The owner takes it back, offers it again, and Bob declines.
    const refreshTaker = await holdGoalRefresh(taker.page, goal);
    await owner.main.getByRole("button", { name: "Take back" }).click();
    await owner.main.getByText("Offered to Bob.").waitFor({ state: "detached" });
    await counted("take_back", ada);
    await taker.main.getByRole("button", { name: "Accept", exact: true }).click();
    await refreshTaker();
    await offer.waitFor({ state: "detached" });
    t.assert.equal((await goalsOf(bob)).length, 0, "an offer that was taken back starts nothing");
    const offerAgain = async () => {
      await handOver.click();
      await dialog.getByRole("radio", { name: "Bob" }).check();
      await send.click();
      await owner.main.getByText("Offered to Bob.").waitFor();
      await taker.page.reload();
      await offer.waitFor({ timeout: 30_000 });
    };
    await offerAgain();
    await taker.main.getByRole("button", { name: "Decline" }).click();
    await offer.waitFor({ state: "detached" });
    await counted("decline", bob);
    t.assert.equal(await rowOf(goal), before, "a declined offer changed nothing either");
    await owner.page.reload();
    await handOver.waitFor({ timeout: 30_000 });

    // Bob accepts and goes on in a goal of their own, with the plan, the progress and what is left of the credits.
    await offerAgain();
    await taker.main.getByRole("button", { name: "Accept", exact: true }).click();
    await t.waitFor(async () => (await goalsOf(bob)).length === 1, { message: "the new goal" });
    const [taken] = await goalsOf(bob);
    await taker.page.waitForURL(`**/goals/${taken.id}`);
    t.assert.deepEqual([taken.cap, taken.status], [2_600 * CREDIT, "active"]);
    const handed = "Ada handed this goal over to Bob.";
    await taker.main.getByText(handed).waitFor({ timeout: 30_000 });
    await taker.facts.getByText("0 / 2,600").waitFor();
    await taker.facts.getByText("Invite in batches").waitFor();
    await taker.main.getByRole("button", { name: "Stop goal" }).waitFor();
    t.assert.equal(await taker.facts.getByRole("radio", { name: /^Only me/ }).isChecked(), true, "nobody else can open it yet");
    t.assert.equal(await taker.main.getByText("Weekdays only, please").count(), 0, "a new conversation");
    await counted("accept", bob);
    await looks(t, taker.page, "handover-new", "The new goal of the person who took it over.");
    await taker.main.getByRole("link", { name: "Earlier conversation" }).click();
    await taker.page.waitForURL(`**/goals/${goal}`);

    // The old goal has ended for good, and its conversation stays readable for everyone who was in it.
    for (const { page, main } of [owner, other, taker]) {
      await page.goto(`${web.url}/goals/${goal}`);
      await main.getByText(handed).waitFor({ timeout: 30_000 });
      await main.getByText("Understood. I only offer weekdays.").waitFor();
      t.assert.equal(await main.getByRole("button", { name: /^(Hand over|Accept|Stop goal|Pause)$/ }).count(), 0);
    }
    await looks(t, owner.page, "handover-old", "The goal that was handed over, as its old owner sees it.");
    for (const { page } of [owner, other]) {
      await page.goto(`${web.url}/goals/${taken.id}`);
      await page.getByText("Goal not found").waitFor({ timeout: 30_000 });
    }

    // Nothing is left of the credits, so the page asks for a cap first. Until there is one, nothing changes.
    const spent = await start({ conversation: "goal-" + "s".repeat(32), cap: 300, spent: 300, status: "paused", title: "Compare three payroll tools" });
    for (const memberId of [members.get(bob), cleoId]) {
      await t.query('INSERT INTO chat_participant ("organizationId","chatId","memberId","addedByUserId") SELECT "organizationId","chatId",$2,$3 FROM reminder WHERE id=$1', [spent, memberId, ada.userId]);
    }
    await owner.page.goto(`${web.url}/goals/${spent}`);
    await handOver.click({ timeout: 30_000 });
    await dialog.getByRole("radio", { name: "Bob" }).check();
    await send.click();
    await owner.main.getByText("Offered to Bob.").waitFor();
    const unchanged = await rowOf(spent);
    await taker.page.goto(`${web.url}/goals/${spent}`);
    await taker.main.getByRole("button", { name: "Accept", exact: true }).click({ timeout: 30_000 });
    const cap = taker.page.getByRole("dialog", { name: "Credit cap" });
    await cap.waitFor();
    t.assert.deepEqual([(await goalsOf(bob)).length, await rowOf(spent)], [1, unchanged]);
    await t.screenshot(taker.page, "handover-cap", { caption: "Without credits left, the new owner sets a cap first.", fullPage: false });
    await cap.getByRole("textbox").fill("800");
    await cap.getByRole("button", { name: "Save" }).click();
    await t.waitFor(async () => (await goalsOf(bob)).length === 2, { message: "the second goal" });
    const second = (await goalsOf(bob))[1];
    await taker.page.waitForURL(`**/goals/${second.id}`);
    t.assert.deepEqual([second.cap, second.status], [800 * CREDIT, "active"]);
    await cap.waitFor({ state: "detached" });

    // Every language, with long names, on the narrowest page.
    const long = await start({ conversation: "goal-" + "l".repeat(32), title: "Abstimmung der Lieferantenverträge für das Geschäftsjahr" });
    await t.query('INSERT INTO chat_participant ("organizationId","chatId","memberId","addedByUserId") SELECT "organizationId","chatId",$2,$3 FROM reminder WHERE id=$1', [long, members.get(bob), ada.userId]);
    await t.query('UPDATE "user" SET name=$2 WHERE id=$1', [ada.userId, "Annegret Wagenknecht-Oberschmidt"]);
    await t.query('UPDATE "user" SET name=$2 WHERE id=$1', [bob.userId, "Maximilian-Alexander Freiherr von Hohenstein"]);
    const words = { zh: ["转交", "转交", "撤回", "接受"], "pt-BR": ["Transferir", "Transferir", "Retirar oferta", "Aceitar"], de: ["Übergeben", "Übergeben", "Zurücknehmen", "Annehmen"] };
    for (const [locale, [hand, give, back, take]] of Object.entries(words)) {
      for (const user of [ada, bob]) await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [user.userId, locale]);
      const mine = await open(ada, members.get(ada), { locale }), theirs = await open(bob, members.get(bob), { locale });
      await mine.page.goto(`${web.url}/goals/${long}`);
      await mine.main.getByRole("button", { name: hand, exact: true }).click({ timeout: 30_000 });
      await looks(t, mine.page, `handover-dialog-${locale}`, "The dialog in another language.");
      await mine.page.getByRole("dialog").getByRole("button", { name: give, exact: true }).click();
      await mine.main.getByRole("button", { name: back, exact: true }).waitFor();
      await looks(t, mine.page, `handover-offered-${locale}`, "The offer in another language.");
      await theirs.page.goto(`${web.url}/goals/${long}`);
      await theirs.main.getByRole("button", { name: take, exact: true }).waitFor({ timeout: 30_000 });
      await looks(t, theirs.page, `handover-asked-${locale}`, "What the offered person reads, in another language.");
      await mine.main.getByRole("button", { name: back, exact: true }).click();
      await mine.main.getByRole("button", { name: hand, exact: true }).waitFor();
      for (const { page } of [mine, theirs]) await page.close();
    }
    for (const { page } of [owner, taker, other]) t.assert.deepEqual(page.errors.filter((error) => !/40[049]/.test(error)), []);
  } finally {
    await close();
  }
}, { timeout: 420_000, billing: true });

test("goals: an admin takes over the goal of someone who left the team", async (t) => {
  const { ada, bob, team, members, seed, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  try {
    const cleo = await t.member(ada, team, "Cleo"), title = "Book ten café interviews", all = new Map();
    const start = async (letter) => {
      const conversation = "goal-" + letter.repeat(32), at = new Date().toISOString();
      const goal = await seed(bob, { title, conversation, cap: 3000, spent: 400, next: hours(20), visibility: "personal", board: {
        doneWhen: "Ten interviews have a confirmed time", progress: "6 of 10 interviews booked",
        plan: [{ step: "Pick 30 cafés", done: true }, { step: "Invite in batches", done: false }],
        log: [{ at: hours(-30), text: "30 cafés picked" }, { at: hours(-3), text: "6 of 10 interviews booked" }],
      } });
      all.set(conversation, { goalId: goal, shared: true, messages: [
        { id: "m1", role: "user", by: { memberId: members.get(bob), name: "Bob" }, metadata: { at }, parts: [{ type: "text", text: "Weekdays only, please" }] },
        { id: "reply:m1:1", role: "assistant", metadata: { at }, parts: [{ type: "text", text: "Understood. I only offer weekdays." }] },
      ] });
      return goal;
    };
    const goal = await start("o");
    const open = async (user, options = {}) => {
      const page = await visitorPage(t, user, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC", ...options });
      await talks(page, async () => "Noted.", { all, viewer: { memberId: members.get(user) } });
      return { page, main: page.getByRole("main"), facts: page.getByRole("complementary").filter({ visible: true }) };
    };
    const admin = await open(ada), member = await open(cleo), titled = admin.main.getByRole("link", { name: new RegExp(title) });

    // While Bob is in the team, the admin sees a number and nothing else.
    await admin.page.goto(web.url + "/goals?tab=team");
    await admin.main.getByText("1 open", { exact: true }).waitFor({ timeout: 90_000 });
    t.assert.equal(await titled.count(), 0);
    await admin.page.goto(`${web.url}/goals/${goal}`);
    await admin.main.getByText("Goal not found").waitFor({ timeout: 30_000 });

    await t.api(ada, "/api/auth/organization/remove-member", { method: "POST", body: { memberIdOrEmail: members.get(bob), organizationId: team.id } });
    await admin.page.goto(web.url + "/goals?tab=team");
    await titled.waitFor({ timeout: 30_000 });
    await looks(t, admin.page, "left-team", "The goal of someone who left the team, among the team’s goals.");
    await titled.click();
    await admin.main.getByText("Bob has left the team. You can go on in a new goal with the plan, the progress and the remaining credits. From then on Setall uses your accounts and any shared or team accounts you can use, and you approve what it does. If an account is missing, connect it in Integrations first.").waitFor({ timeout: 30_000 });
    await admin.main.getByText("Weekdays only, please").waitFor();
    await admin.main.getByText("Understood. I only offer weekdays.").waitFor();
    await admin.main.getByText("This goal is paused, so nobody can write here.").waitFor();
    t.assert.equal(await admin.main.getByRole("textbox").or(admin.main.getByRole("radio")).count(), 0, "the admin only reads");
    t.assert.equal(await admin.main.getByRole("button", { name: /^(Accept|Decline|Hand over|Pause|Resume|Stop goal|Change)/ }).count(), 0);
    await looks(t, admin.page, "left-goal", "The admin reads the whole conversation and can take the goal over.");
    await admin.main.getByRole("link", { name: "Goals", exact: true }).click();
    await titled.click({ timeout: 30_000 });

    // A member finds nothing of it.
    await member.page.goto(`${web.url}/goals/${goal}`);
    await member.main.getByText("Goal not found").waitFor({ timeout: 90_000 });

    await admin.main.getByRole("button", { name: "Take over", exact: true }).click({ timeout: 30_000 });
    const goalsOfAda = () => t.query('SELECT id, "capMicros"::int AS cap, status FROM reminder WHERE "createdByUserId"=$1 AND "capMicros" IS NOT NULL', [ada.userId]);
    await t.waitFor(async () => (await goalsOfAda()).length === 1, { message: "the new goal" });
    const [taken] = await goalsOfAda(), entry = "Ada took this goal over after Bob left the team.";
    await admin.page.waitForURL(`**/goals/${taken.id}`);
    t.assert.deepEqual([taken.cap, taken.status], [2_600 * CREDIT, "active"]);
    await admin.main.getByText(entry).waitFor({ timeout: 30_000 });
    await admin.facts.getByText("0 / 2,600").waitFor();
    await admin.main.getByRole("button", { name: "Stop goal" }).waitFor();
    t.assert.equal(await admin.main.getByText("Weekdays only, please").count(), 0, "a new conversation");
    await admin.facts.getByText("Nobody else can open this goal. If you leave the team before it ends, admins can read it and take it over.").waitFor();
    await t.waitFor(() => t.posthog.events.some(({ event, distinct_id, properties }) => event === "waka_goal_changed" && properties.action === "take_over" && distinct_id === ada.userId), { message: "the event" });
    await looks(t, admin.page, "left-new", "The admin’s new goal.");

    // The old goal has ended. The new one leads to it, and the admin can still read it.
    await admin.main.getByRole("link", { name: "Earlier conversation" }).click();
    await admin.page.waitForURL(`**/goals/${goal}`);
    await admin.main.getByText(entry).waitFor({ timeout: 30_000 });
    await admin.main.getByText("Understood. I only offer weekdays.").waitFor();
    t.assert.equal(await admin.main.getByRole("button", { name: "Take over", exact: true }).count(), 0);

    // Every language, with a long name, on the narrowest page.
    const long = await start("l");
    await t.query('UPDATE "user" SET name=$2 WHERE id=$1', [bob.userId, "Maximilian-Alexander Freiherr von Hohenstein"]);
    for (const [locale, name] of [["zh", "接手"], ["pt-BR", "Assumir"], ["de", "Übernehmen"]]) {
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const local = await open(ada, { locale });
      await local.page.goto(`${web.url}/goals/${long}`);
      await local.main.getByRole("button", { name, exact: true }).waitFor({ timeout: 30_000 });
      await looks(t, local.page, `left-goal-${locale}`, "What the admin reads, in another language.");
      await local.page.close();
    }

    // Bob comes back as a new member. His goal is among his own again, the admin loses it, and he goes on with it.
    await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, "en"]);
    await t.query('UPDATE "user" SET name=$2 WHERE id=$1', [bob.userId, "Bob"]);
    await t.query('INSERT INTO member (id, "organizationId", "userId", role) VALUES ($1, $2, $3, $4)', ["back-" + bob.userId, team.id, bob.userId, "member"]);
    await admin.page.goto(`${web.url}/goals/${long}`);
    await admin.main.getByText("Goal not found").waitFor({ timeout: 30_000 });
    members.set(bob, "back-" + bob.userId);
    const back = await open(bob);
    await back.page.goto(web.url + "/goals");
    await back.main.getByRole("link", { name: new RegExp(title) }).waitFor({ timeout: 30_000 });
    t.assert.equal(await back.main.getByRole("heading", { name: "Team", exact: true }).count(), 0, "his own goal, not one of the team");
    await looks(t, back.page, "back-list", "The goal of someone who came back, among their own.");
    await back.main.getByRole("link", { name: new RegExp(title) }).click();
    await back.main.getByText("After you left the team, this goal was paused.").waitFor({ timeout: 30_000 });
    await looks(t, back.page, "back-goal", "Whoever came back can go on with their goal.");
    await back.main.getByRole("button", { name: "Resume", exact: true }).click();
    await back.page.waitForURL((url) => /\/goals\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith(long));
    await back.main.getByText("Bob came back to the team and continued this goal.").waitFor({ timeout: 30_000 });
    await back.main.getByRole("button", { name: "Stop goal" }).waitFor();
    for (const { page } of [admin, member, back]) t.assert.deepEqual(page.errors.filter((error) => !/40[049]/.test(error)), []);
  } finally {
    await close();
  }
}, { timeout: 300_000, billing: true });

test("goals: Slack goals, a teammate's goal, phones and languages", async (t) => {
  const { ada, bob, team, members, channels, seed, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "0" });
  const shot = async (page, name, caption, options) => {
    await fits(t, page, name);
    await t.screenshot(page, name, { caption, ...options });
  };
  try {
    // What Bob and Waka wrote about his web goal, as others in the team read it.
    const written = new Map([["goal-" + "b".repeat(32), { shared: true, messages: [
      { id: "m1", role: "user", by: { memberId: members.get(bob), name: "Bob" }, metadata: { at: hours(-6) }, parts: [{ type: "text", text: "Start with the pricing page" }] },
      { id: "reply:m1:1", role: "assistant", metadata: { at: hours(-6) }, parts: [{ type: "text", text: "I check the pricing page first." }] },
    ] }]]);
    const reads = (reader, user) => talks(reader, () => null, { all: written, viewer: { memberId: members.get(user) } });
    const page = await t.page(ada, { timezoneId: "UTC" });
    await reads(page, ada);
    const main = page.getByRole("main");
    const facts = page.getByRole("complementary", { name: "Plan and credits" });
    const chat = page.getByRole("log");
    await addToSlack(page, web);
    t.assert.deepEqual((await nav(page).allTextContents()).slice(0, 2), ["Chat", "Goals"]);

    const interviews = await seed(ada, {
      title: "Book ten customer interviews", channel: "CRESEARCH", next: hours(20), spent: 142,
      board: {
        doneWhen: "Ten customer interviews about reports are confirmed by January 15.",
        plan: [{ step: "Pick customers who use reports often", done: true }, { step: "Send the first emails", done: true },
          { step: "Follow up with people who have not replied", done: false }, { step: "Book the remaining interviews", done: false }],
        progress: "7 of 10 interviews booked", waitingFor: "Approve the follow-up email to the 12 people who have not replied.", waitingSince: hours(-3),
        log: [{ at: hours(-70), text: "Found 42 customers who use reports often" }, { at: hours(-46), text: "Sent the first 15 emails" },
          { at: hours(-0.1), text: "7 of 10 interviews booked" }],
      },
    });
    const invoices = await seed(ada, {
      title: "Collect the overdue invoices", channel: "DADA", next: hours(44), spent: 60, cap: 300,
      board: {
        doneWhen: "All nine overdue invoices are paid or have an agreed date.",
        plan: [{ step: "List the overdue invoices", done: true }, { step: "Remind each customer", done: false }, { step: "Agree on dates with the rest", done: false }],
        progress: "6 of 9 invoices paid", log: [{ at: hours(-50), text: "Listed 9 overdue invoices" }, { at: hours(-26), text: "6 of 9 invoices paid" }],
      },
    });
    await seed(ada, {
      title: "Compare office suppliers", channel: "DADA", status: "paused", spent: 200, cap: 200,
      board: { doneWhen: "A table compares five suppliers.", plan: [{ step: "Ask for quotes", done: false }], progress: "3 of 5 quotes received" },
    });
    const result = "## Help center is live\n\nAll **48 articles** moved over.\n\n- Search works in four languages\n- Old links redirect";
    const help = await seed(ada, {
      title: "Launch the new help center", channel: "CSUPPORT", status: "completed", spent: 310, ended: 30,
      board: { doneWhen: "Every article is moved and the old links work.", plan: [{ step: "Move the articles", done: true }, { step: "Check the links", done: true }],
        progress: "All articles moved", result, log: [{ at: hours(-54), text: "All articles moved" }, { at: hours(-30), text: result }] },
    });
    await seed(ada, {
      title: "Find a venue for the offsite", channel: "DADA", status: "cancelled", ended: 90,
      board: { doneWhen: "A venue is booked.", plan: [{ step: "Shortlist venues", done: false }] },
    });
    const website = await seed(bob, {
      title: "Launch the new website", conversation: "goal-" + "b".repeat(32), visibility: "org", next: hours(5), spent: 215, cap: 500,
      board: {
        doneWhen: "All 23 pages are live.", progress: "14 pages checked, 9 to go", log: [{ at: hours(-4), text: "The pricing page is live" }],
        plan: Array.from({ length: 12 }, (_, i) => ({ step: `Step number ${i + 1}`, done: i < 6 })),
      },
    });
    const source = randomUUID();
    await t.query(`INSERT INTO event_source (id,"organizationId",kind,name,"appTriggerId","appTriggerConfig","ownerMemberId")
      VALUES ($1,$2,'app','Gmail · ada@paperkite.example','gmail.on_message_received','{}',$3)`, [source, team.id, members.get(ada)]);
    await t.query(`INSERT INTO event_handler (id,"organizationId","sourceId","reminderId",title,instruction,match)
      VALUES ($1,$2,$3,$4,'Invoices','Continue the goal.','{"threadId":["secret-thread"]}')`, [randomUUID(), team.id, source, invoices]);

    // The list, in order: what waits, the rest of mine, and what ended. An admin has the team's goals under Team.
    await page.getByRole("button", { name: "Skip for now" }).click();
    await goalsLink(page).click();
    await page.getByRole("main").getByText("1 goal is waiting for you", { exact: true }).waitFor({ timeout: 60_000 });
    await page.getByRole("heading", { name: "Goals", level: 1, exact: true }).waitFor();
    const rows = main.getByRole("listitem");
    const listed = (await rows.allInnerTexts()).map((text) => text.replaceAll(/\s*\n\s*/g, " | "));
    for (const [index, parts] of [
      [0, ["Approve the follow-up email to the 12 people", "Book ten customer interviews, waiting for 3 hours", "Answer"]],
      [1, ["Collect the overdue invoices", "6 of 9 invoices paid", "Checks"]],
      [2, ["Compare office suppliers", "3 of 5 quotes received", "Paused"]],
      [3, ["Launch the new help center", "Finished"]],
      [4, ["Find a venue for the offsite", "Stopped"]],
    ]) for (const part of parts) t.assert.ok(listed[index].includes(part), `${part} in ${listed[index]}`);
    t.assert.equal(listed.length, 5);
    t.assert.match(await page.getByRole("link", { name: "Open Slack" }).getAttribute("href"), /^https:\/\/slack\.com\/app_redirect\?app=AE2E/);
    t.assert.equal(await page.getByRole("link", { name: "New goal" }).count(), 0, "goals in web chat are off for this team");
    await goalsLink(page).getByLabel("1 goal is waiting for you").waitFor();
    await shot(page, "list", "What waits comes first, then the member’s other goals, and what ended.");

    // The server already draws the menu item on a later load, and nothing moves while the page fills in.
    const html = await (await page.request.get(web.url + "/goals")).text();
    t.assert.match(html, /href="\/goals"/);
    await page.reload();
    await rows.first().waitFor();
    const shift = await page.evaluate(() => new Promise((resolve) => {
      let sum = 0;
      new PerformanceObserver((list) => { for (const entry of list.getEntries()) sum += entry.value; }).observe({ type: "layout-shift", buffered: true });
      setTimeout(() => resolve(sum), 500);
    }));
    t.assert.ok(shift < 0.02, `layout shift ${shift}`);

    // A Slack goal that waits, opened with the keyboard. Its answer belongs in its thread.
    await rows.first().getByRole("link").focus();
    await page.keyboard.press("Enter");
    await chat.getByText("Approve the follow-up email to the 12 people who have not replied.").waitFor({ timeout: 60_000 });
    const permalink = "https://paperkite.slack.com/archives/CRESEARCH/p1700000000000001";
    t.assert.equal(await main.getByRole("link", { name: "Answer in Slack" }).getAttribute("href"), permalink);
    t.assert.equal(await main.getByRole("textbox").count(), 0, "a Slack goal has no message box here");
    t.assert.equal(await main.getByRole("radio").count(), 0, "who sees a Slack goal follows its channel");
    await main.getByText("7 of 10 interviews booked").first().waitFor();
    await facts.getByText("142 / 500").waitFor();
    t.assert.match(await page.locator('[aria-current="step"]:visible').innerText(), /Follow up with people who have not replied/);
    t.assert.doesNotMatch(await main.innerText(), /CRESEARCH|TGOALS|secret-thread/);
    await shot(page, "slack-waiting", "A Slack goal: the same page, with one way to its thread.");

    // The cap: whole credits, above what is used.
    const change = facts.getByRole("button", { name: "Change cap" });
    await change.click();
    const dialog = page.getByRole("dialog");
    const cap = dialog.getByRole("textbox", { name: "Credit cap" });
    t.assert.equal(await cap.inputValue(), "500");
    for (const wrong of ["142", "600.5", ""]) {
      await cap.fill(wrong);
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.getByText("Enter a whole number above 142.").waitFor();
    }
    await cap.fill("800");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await facts.getByText("142 / 800").waitFor();
    t.assert.equal(await change.evaluate((element) => element === document.activeElement), true, "focus returns to the button");

    // Pause and resume, then stop for good.
    await page.goto(`${web.url}/goals/${invoices}`);
    await facts.getByText("Sooner on a reply to an email (Gmail · ada@paperkite.example)").waitFor({ timeout: 30_000 });
    t.assert.equal(await main.getByRole("link", { name: "Open in Slack" }).count(), 1);
    t.assert.deepEqual(await column(page), [dateOf(hours(-50)), "Listed 9 overdue invoices", dateOf(hours(-26)), "6 of 9 invoices paid"], "what Setall wrote down, each under its day");
    await shot(page, "slack-in-progress", "What happened by day, where it stands, and the plan beside it.");
    await main.getByRole("button", { name: "Pause" }).click();
    // Resume takes the place of Pause and keeps the focus.
    await main.locator("header").getByRole("button", { name: "Resume" }).waitFor();
    t.assert.equal(await main.getByRole("button", { name: "Resume" }).count(), 1);
    t.assert.equal(await main.getByRole("button", { name: "Resume" }).evaluate((element) => element === document.activeElement), true);
    t.assert.deepEqual(await t.query('SELECT status,"nextRunAt" FROM reminder WHERE id=$1', [invoices]), [{ status: "paused", nextRunAt: null }]);
    // A charge that arrived during the pause can reach the cap. Resume then asks for a higher one.
    await t.query('UPDATE reminder SET "capMicros"=$2 WHERE id=$1', [invoices, 60 * CREDIT]);
    await main.locator("header").getByRole("button", { name: "Resume" }).click();
    await cap.fill("300");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.waitFor({ state: "detached" });
    await main.getByRole("button", { name: "Pause" }).waitFor();
    await facts.getByText("60 / 300").waitFor();
    await main.getByRole("button", { name: "Stop goal" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await main.getByRole("button", { name: "Stop goal" }).click();
    await page.getByRole("alertdialog").getByText("You can’t resume it later.").waitFor();
    await page.getByRole("alertdialog").getByRole("button", { name: "Stop goal" }).click();
    await main.getByText(/Stopped .*, 60 credits used/).waitFor();
    for (const name of ["Pause", "Resume", "Stop goal", "Change cap"]) t.assert.equal(await main.getByRole("button", { name, exact: true }).count(), 0);

    await page.goto(`${web.url}/goals/${help}`);
    await chat.getByText("Help center is live").waitFor();
    t.assert.equal(await main.getByText("48 articles").getAttribute("data-streamdown"), "strong");
    t.assert.equal(await main.getByText("## Help center").count(), 0, "the history does not repeat the result");
    await shot(page, "slack-done", "A finished goal ends with its result.");

    // A teammate's goal that is open to the team, with its conversation. An admin can change its cap, and nothing else.
    await page.goto(`${web.url}/goals/${website}`);
    await main.getByText("Bob’s goal").waitFor({ timeout: 30_000 });
    for (const text of ["Start with the pricing page", "I check the pricing page first.", "The pricing page is live"]) await chat.getByText(text).waitFor();
    await facts.getByText("All 23 pages are live.").waitFor();
    await facts.getByText("5 earlier steps done").click();
    t.assert.equal(await main.getByRole("listitem").filter({ hasText: "Step number" }).count(), 12);
    await main.getByText("To write here, ask Bob to add you.").waitFor();
    t.assert.equal(await main.getByRole("textbox").count(), 0);
    t.assert.deepEqual((await main.getByRole("button").allInnerTexts()).filter(Boolean), ["Change cap"]);
    await main.getByRole("button", { name: "Change cap" }).click();
    await cap.fill("900");
    await page.keyboard.press("Enter");
    await facts.getByText("215 / 900").waitFor();
    await shot(page, "team-goal", "What a teammate opened to the team, for an admin.");
    // Out of credits, a higher cap from an admin is not enough: the goal goes on when its owner says so.
    const credits = (status, cap) => t.query('UPDATE reminder SET status=$2, "capMicros"=$3 WHERE id=$1', [website, status, cap * CREDIT]);
    await credits("paused", 215);
    const size = page.viewportSize();
    await page.setViewportSize(PHONE);
    await page.reload();
    await chat.getByText("215 credits used, so it stops here").waitFor({ timeout: 30_000 });
    await main.getByRole("button", { name: "Out of credits" }).waitFor();
    await shot(page, "team-goal-capped", "A teammate’s goal that used up its credits, on a phone.");
    await page.setViewportSize(size);
    await credits("active", 900);

    // With billing off the API leaves credits out, and so does the page.
    await page.route("**/goals/" + interviews, async (route) => {
      if (route.request().resourceType() !== "fetch" || !route.request().url().includes("/api/")) return route.continue();
      const response = await route.fetch(), body = await response.json();
      delete body.goal.credits;
      await route.fulfill({ response, json: body });
    });
    await page.goto(`${web.url}/goals/${interviews}`);
    await facts.waitFor();
    t.assert.equal(await facts.getByText("Credits").count(), 0);

    // A page that cannot load says so and tries again.
    let broken = true;
    await page.route("**/api/orgs/*/goals/" + invoices, (route) => broken ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.continue());
    await page.goto(`${web.url}/goals/${invoices}`);
    const retry = main.getByRole("button", { name: "Retry" });
    await retry.waitFor({ timeout: 30_000 });
    broken = false;
    await retry.click();
    await main.getByText(/Stopped .*, 60 credits used/).waitFor();
    // So does the list when its reply was cut off on the way.
    broken = true;
    await page.route("**/api/orgs/*/goals", (route) => broken ? route.fulfill({ contentType: "application/json", body: '{"goals":[' }) : route.continue());
    await page.goto(web.url + "/goals");
    await retry.waitFor({ timeout: 30_000 });
    broken = false;
    await retry.click();
    await main.getByRole("link", { name: /Approve the follow-up email/ }).waitFor();

    // Without goals in web chat, someone with none, and in none of the channels that have one, learns how to start one in Slack.
    channels.CRESEARCH.people = channels.CSUPPORT.people = [];
    await t.query('UPDATE reminder SET visibility=\'personal\', "createdByUserId"=$2 WHERE id=$1', [website, ada.userId]);
    const empty = await t.page(bob);
    await empty.goto(web.url + "/goals");
    await empty.getByText("Give Setall a goal in Slack").waitFor({ timeout: 60_000 });
    await shot(empty, "empty-slack", "What a goal is, and a message to copy into Slack.");
    await empty.getByRole("button", { name: "Copy" }).click();
    await empty.getByText("Copied", { exact: true }).waitFor();
    delete channels.CRESEARCH.people;
    delete channels.CSUPPORT.people;
    await t.query('UPDATE reminder SET visibility=\'org\', "createdByUserId"=$2 WHERE id=$1', [website, bob.userId]);

    // A phone: the plan folds into one line that opens over the conversation.
    await t.query("UPDATE reminder SET status='active',\"nextRunAt\"=$2 WHERE id=$1", [invoices, hours(44)]);
    const phone = await t.page(ada, { viewport: PHONE, timezoneId: "UTC" });
    await reads(phone, ada);
    const small = phone.getByRole("main");
    await phone.goto(web.url + "/goals");
    await small.getByRole("link", { name: /Approve the follow-up email/ }).waitFor({ timeout: 30_000 });
    await shot(phone, "list-390", "The list on a phone.");
    await phone.getByRole("button", { name: "Open navigation" }).or(phone.getByLabel("1 goal is waiting for you")).first().waitFor();
    await phone.goto(`${web.url}/goals/${interviews}`);
    const fold = small.getByRole("button", { name: /Follow up with people who have not replied/ });
    await fold.waitFor({ timeout: 30_000 });
    await shot(phone, "slack-waiting-390", "What the goal waits for. The plan is one line above the conversation.");
    await fold.click();
    const open = small.locator("[id]:visible").filter({ has: phone.getByText("142 / 800") }).last();
    await open.getByText("Ten customer interviews about reports are confirmed by January 15.").waitFor();
    await shot(phone, "facts-390", "The plan and credits open on tap.", { fullPage: false });
    await phone.keyboard.press("Escape");
    t.assert.equal(await fold.getAttribute("aria-expanded"), "false");
    t.assert.equal(await fold.evaluate((element) => element === document.activeElement), true);
    await phone.goto(`${web.url}/goals/${invoices}`);
    await small.getByRole("button", { name: "More actions" }).click({ timeout: 30_000 });
    await phone.getByRole("menuitem", { name: "Pause" }).click();
    await small.getByRole("button", { name: "Resume" }).waitFor();
    await phone.goto(`${web.url}/goals/${website}`);
    await small.getByText("Bob’s goal").waitFor({ timeout: 30_000 });
    await shot(phone, "team-goal-390", "A teammate’s goal on a phone.");
    const pages = [page, empty, phone];

    // Every language, on the narrowest page.
    for (const [locale, waiting, menu] of [["zh", "等你决定", "目标"], ["pt-BR", "Aguardando você", "Metas"], ["de", "Wartet auf Sie", "Ziele"]]) {
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const local = await t.page(ada, { locale, viewport: PHONE });
      pages.push(local);
      await local.goto(web.url + "/goals");
      await local.getByRole("main").getByRole("link", { name: /Approve the follow-up email/ }).waitFor();
      await shot(local, `list-${locale}-390`, "The list in another language.");
      await local.locator('[data-sidebar="trigger"]:visible').first().click();
      t.assert.equal((await nav(local).nth(1).locator("span").first().innerText()).trim(), menu, `${locale}: the name in the menu`);
      await local.goto(`${web.url}/goals/${interviews}`);
      await local.getByRole("main").locator("button:visible").filter({ hasText: waiting }).waitFor();
      await shot(local, `goal-${locale}-390`, "A goal in another language.");
    }
    for (const each of pages) t.assert.deepEqual(each.errors.filter((error) => !/404|503/.test(error)), []);
  } finally {
    await close();
  }
}, { timeout: 200_000, billing: true });

test("goals: the team's goals for an admin, and a channel's goals for whoever is in it", async (t) => {
  const { ada, bob, team, members, channels, seed, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  const texts = async (locator) => (await locator.allInnerTexts()).map((text) => text.replaceAll(/\s*\n\s*/g, " | "));
  const plan = (done, count) => Array.from({ length: count }, (_, i) => ({ step: `Step ${i + 1}`, done: i < done }));
  const secret = { doneWhen: "PRIVATE condition", plan: [{ step: "PRIVATE step", done: false }], progress: "PRIVATE progress" };
  try {
    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    const main = page.getByRole("main");
    const tab = (name) => main.getByRole("tab", { name, exact: true });
    const heading = (name) => main.getByRole("heading", { name, level: 1 });
    await addToSlack(page, web);
    await page.getByRole("button", { name: "Skip for now" }).click();

    // Nobody has a goal yet: the first one begins under Mine, and Team is one line.
    await goalsLink(page).click();
    await heading("What result do you want?").waitFor({ timeout: 60_000 });
    t.assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, "the switch leaves the empty page as tall as the screen");
    await looks(t, page, "team-mine-empty", "An admin without a goal of their own.");
    await tab("Team").click();
    await main.getByText("No goals in progress", { exact: true }).waitFor({ timeout: 30_000 });
    await looks(t, page, "team-none", "The team has no goals yet.");

    const cleo = await t.member(ada, team, "Karoline-Magdalena von Hohenlohe-Schillingsfürst");
    members.set(cleo, (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, cleo.userId]))[0].id);
    await seed(ada, { title: "Renew the office lease", conversation: "goal-" + "a".repeat(32), next: hours(30), spent: 40, board: { doneWhen: "Signed", plan: plan(1, 3), progress: "Two offers are in" } });
    const interviews = await seed(bob, {
      title: "Book ten customer interviews", channel: "CRESEARCH", next: hours(20), spent: 1420, cap: 3000,
      board: { doneWhen: "PRIVATE condition", plan: plan(2, 4), progress: "7 of 10 interviews booked", waitingFor: "PRIVATE question", waitingSince: hours(-75), log: [{ at: hours(-80), text: "PRIVATE log" }] },
    });
    await seed(cleo, { title: "Answer every support question within a day", channel: "CSUPPORT", next: hours(5), spent: 215, board: { doneWhen: "Done", plan: plan(1, 5), progress: "14 questions are open", waitingFor: "PRIVATE question", waitingSince: hours(-3) } });
    await seed(bob, { title: "Launch the new website", conversation: "goal-" + "b".repeat(32), visibility: "org", next: hours(5), spent: 96, board: { doneWhen: "Live", plan: plan(6, 12), progress: "14 pages checked, 9 to go" } });
    await seed(cleo, { title: "Compare office suppliers", channel: "CSUPPORT", status: "paused", board: { doneWhen: "Done", plan: plan(0, 2), progress: "3 of 5 quotes received" } });
    await seed(bob, { title: "Move the help center", channel: "CSUPPORT", status: "completed", spent: 310, ended: 30, board: { doneWhen: "Done", plan: plan(2, 2), progress: "All articles moved", result: "Live" } });
    await seed(bob, { title: "PRIVATE raise", channel: "DBOB", next: hours(9), spent: 60, board: { ...secret, waitingFor: "PRIVATE question", waitingSince: hours(-30) } });
    const contract = await seed(bob, { title: "PRIVATE contract", channel: "CLEGAL", next: hours(9), spent: 12, board: secret });
    await seed(bob, { title: "PRIVATE and over", conversation: "goal-" + "c".repeat(32), status: "completed", ended: 5, spent: 900, board: secret });

    // What waits the longest comes first. Of a private goal only its place in a number shows.
    const [response] = await Promise.all([page.waitForResponse((each) => each.url().endsWith("/goals?scope=team")), page.reload()]);
    t.assert.doesNotMatch(await response.text(), /PRIVATE/);
    await main.getByText("2 goals have waited longer than a day", { exact: true }).waitFor({ timeout: 30_000 });
    t.assert.equal(await tab("Team").getAttribute("aria-selected"), "true", "the choice is in the address");
    const rows = await texts(main.getByRole("listitem"));
    for (const [index, parts] of [
      ["Book ten customer interviews", "Bob · 7 of 10 interviews booked", "Waiting for 3 days", "1,420 credits"],
      ["Answer every support question within a day", "Karoline-Magdalena von Hohenlohe-Schillingsfürst · 14 questions are open", "Waiting for 3 hours", "215 credits"],
      ["Launch the new website", "Bob · 14 pages checked, 9 to go", "Checks", "96 credits"],
      ["Renew the office lease", "Ada · Two offers are in", "Checks", "40 credits"],
      ["Compare office suppliers", "Paused", "0 credits"],
      ["Bob", "2 open · 1 waiting longer than a day", "72 credits"],
      ["Move the help center", "Finished", "310 credits"],
    ].entries()) for (const part of parts) t.assert.ok(rows[index].includes(part), `${part} in ${rows[index]}`);
    t.assert.equal(rows.length, 7);
    t.assert.deepEqual(await main.getByRole("region").evaluateAll((all) => all.map((each) => each.querySelector("h2")?.textContent)), ["Private goals", "Ended"]);
    t.assert.equal(await main.getByRole("region", { name: "Private goals" }).getByRole("link").count(), 0);
    t.assert.doesNotMatch(await main.innerText(), /PRIVATE/);
    await looks(t, page, "team", "The team’s goals, for an admin.");
    const opened = () => t.posthog.events.filter(({ event, properties }) => event === "waka_team_goals_opened" && properties.org_id === team.id).map(({ properties: { goal_count, private_count, waiting_count, org_id } }) => ({ goal_count, private_count, waiting_count, org_id }));
    await t.waitFor(() => opened().length === 2, { message: "both visits to be counted" });
    t.assert.deepEqual(opened(), [{ goal_count: 0, private_count: 0, waiting_count: 0, org_id: team.id }, { goal_count: 6, private_count: 2, waiting_count: 2, org_id: team.id }]);
    t.assert.doesNotMatch(JSON.stringify(t.posthog.events.filter(({ event }) => event === "waka_team_goals_opened")), /interviews|Bob|Karoline/);

    // The switch is a step in the history, and with the keyboard too.
    await tab("Mine").click();
    await main.getByText("1 goal in progress", { exact: true }).waitFor();
    t.assert.deepEqual((await texts(main.getByRole("listitem"))).map((row) => row.split(" | ")[0]), ["Renew the office lease"], "Mine is the admin's own");
    t.assert.equal(new URL(page.url()).search, "");
    await page.goBack();
    await main.getByText("2 goals have waited longer than a day", { exact: true }).waitFor();
    await page.goForward();
    await main.getByText("1 goal in progress", { exact: true }).waitFor();
    await tab("Mine").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await main.getByText("2 goals have waited longer than a day", { exact: true }).waitFor();

    // A channel's goal reads as a report. It can be opened in Slack and not changed here, by an admin either.
    await main.getByRole("link", { name: /Book ten customer interviews/ }).click();
    await main.getByText("Bob’s goal").waitFor({ timeout: 30_000 });
    t.assert.match(await main.getByRole("link", { name: "Open in Slack" }).getAttribute("href"), /^https:\/\/paperkite\.slack\.com\/archives\/CRESEARCH\/p17\d+$/);
    t.assert.equal(await main.getByRole("textbox").count(), 0);
    t.assert.deepEqual(await buttonsIn(main), ["Copy"]);
    t.assert.doesNotMatch(await main.innerText(), /PRIVATE/);
    await looks(t, page, "team-channel-goal", "A goal in a Slack channel, for someone who can open that channel.");
    await main.getByRole("link", { name: "Goals", exact: true }).click();
    await main.getByText("2 goals have waited longer than a day", { exact: true }).waitFor();
    await page.goto(`${web.url}/goals/${contract}`);
    await main.getByText("Goal not found").waitFor({ timeout: 30_000 });

    // A member has no switch, and asking for the team's goals by hand gives nothing.
    channels.CLEGAL.people.push(cleo.email);
    const member = await t.page(cleo, { timezoneId: "UTC" });
    const theirs = member.getByRole("main");
    await member.goto(web.url + "/goals?tab=team");
    await theirs.getByRole("link", { name: /PRIVATE contract/ }).waitFor({ timeout: 60_000 });
    t.assert.equal(await theirs.getByRole("tab").count(), 0);
    t.assert.deepEqual((await texts(theirs.getByRole("region", { name: "Team", exact: true }).getByRole("listitem"))).map((row) => row.split(" | ")[0]).sort(), ["Book ten customer interviews", "Launch the new website", "PRIVATE contract"]);
    await t.assert.rejects(t.api(cleo, `/api/orgs/${team.id}/goals?scope=team`), /403/);
    await looks(t, member, "team-member", "A member sees the goals of the channels they are in, and has no switch.");
    // Whoever leaves the channel loses its goals.
    channels.CLEGAL.people.pop();
    await member.reload();
    await theirs.getByRole("link", { name: /Book ten customer interviews/ }).waitFor({ timeout: 30_000 });
    t.assert.equal(await theirs.getByText("PRIVATE contract").count(), 0);
    await member.goto(`${web.url}/goals/${contract}`);
    await theirs.getByText("Goal not found").waitFor({ timeout: 30_000 });

    for (const each of [page, member]) t.assert.deepEqual(each.errors.filter((error) => !/404/.test(error)), []);
  } finally {
    await close();
  }
}, { timeout: 300_000, billing: true });

test("goals: the team's goals with forty people, in every language", async (t) => {
  const { ada, bob, team, seed, web, close } = await workspace(t);
  try {
    await seed(bob, { title: "Launch the new website", conversation: "goal-" + "b".repeat(32), visibility: "org", next: hours(5), spent: 96, board: { doneWhen: "Live", plan: [{ step: "Check", done: false }], progress: "14 pages checked, 9 to go", waitingFor: "Which one?", waitingSince: hours(-50) } });
    await seed(bob, { title: "PRIVATE", channel: "DBOB", board: { doneWhen: "PRIVATE", plan: [] } });
    await t.query(`WITH people AS (
        INSERT INTO "user" (id,name,email,"emailVerified","updatedAt") SELECT 'many-' || n || $1, (ARRAY['Annegret Schmidt-Rottluff','Wolfgang Amadeus Oberschlesinger','Dr. Friederike Baumgartner-Lindenthal','Jo Li'])[1 + n % 4] || ' ' || n, 'many-' || n || $1 || '@example.test', true, now()
        FROM generate_series(1,39) n RETURNING id),
      joined AS (INSERT INTO member (id,"organizationId","userId",role) SELECT 'm-' || id, $1, id, 'member' FROM people RETURNING id, "userId"),
      chats AS (INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") SELECT 'c-' || id, $1, 'web', 'web:' || id || ':goal-' || repeat('d', 32), 'p2p', id FROM joined RETURNING id, "threadRootId")
      INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,visibility,kind,"localStart","contextMode","timeZone","updatedAt")
      SELECT 'r-' || chats.id, $1, "userId", chats.id, 'PRIVATE', 'PRIVATE', 1000000, jsonb_build_object('plan', '[]'::jsonb, 'log', '[]'::jsonb, 'waitingFor', 'PRIVATE', 'waitingSince', to_char(now() - (row_number() OVER ()) * interval '2 hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
        'active', 'personal', 'once', date_trunc('minute', now()), 'conversation', 'UTC', now() FROM chats JOIN joined ON joined.id = chats."threadRootId"`, [team.id]);
    for (const [locale, note] of [["de", /Ziele warten seit über einem Tag/], ["zh", /个目标等了超过一天/], ["pt-BR", /metas esperam há mais de um dia/]]) {
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const local = await t.page(ada, { locale, viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
      await local.goto(web.url + "/goals?tab=team");
      await local.getByRole("main").getByText(note).first().waitFor({ timeout: 30_000 });
      t.assert.equal(await local.getByRole("main").getByRole("region").first().getByRole("listitem").count(), 40);
      t.assert.deepEqual(local.errors, []);
      await looks(t, local, `team-40-${locale}`, "Forty people with private goals.");
    }
  } finally {
    await close();
  }
}, { timeout: 120_000, billing: true });

test("goals: the remaining check estimate includes work after approval", async t => {
  const { ada, seed, web, close } = await workspace(t, null);
  try {
    const conversation = "goal-" + randomUUID();
    const id = await seed(ada, {
      title: "Confirm Friday's attendance", conversation, next: hours(1), cap: 1237, spent: 322,
      board: { doneWhen: "Everyone has replied", plan: [{ step: "Send a reminder to the last three guests", done: false }] },
    });
    const [run] = await t.query(`SELECT r."organizationId",r."chatId",o."messageId" FROM reminder r
      JOIN reminder_occurrence o ON r.id=o."reminderId" WHERE r.id=$1`, [id]);
    await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","finishedAt")
      VALUES ($1,$2,$3,'assistant','[]','done',$4,now())`, [randomUUID(), run.organizationId, run.chatId, run.messageId]);
    for (const [locale, count, note] of [
      ["de", "Verbleibende Prüfungen: etwa 1", "Auch die Arbeit nach der Freigabe verbraucht Credits."],
      ["pt-BR", "Verificações restantes: cerca de 1", "O trabalho após a aprovação também consome créditos."],
      ["zh", "剩下的大约还够检查 1 次", "批准后继续执行也会消耗积分。"],
      ["en", "Checks left: about 1", "Work after approval also uses credits."],
    ]) {
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const page = await t.page(ada, { locale, viewport: { width: 1280, height: 900 } });
      const talk = (await talks(page, () => t.assert.fail("no message sent"))).of(conversation);
      talk.goalId = id;
      talk.messages.push({ id: "reply::" + randomUUID(), role: "assistant", parts: [{ type: "text", text: "Three guests have yet to reply." }], metadata: { at: new Date().toISOString() } });
      await page.goto(web.url + "/goals/" + id);
      const credits = page.getByRole("complementary");
      await credits.getByText(count).waitFor({ timeout: 45_000 });
      await credits.getByText(note, { exact: true }).waitFor();
      await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 });
      await fits(t, page, locale);
      await t.screenshot(page, "estimate-" + locale, { caption: "With 915 credits left, the page estimates one more check and explains what else uses credits." });
      if (locale === "zh") {
        await page.setViewportSize(PHONE);
        await page.getByRole("button", { name: /Send a reminder to the last three guests/ }).click();
        await page.getByText(note, { exact: true }).filter({ visible: true }).scrollIntoViewIfNeeded();
        await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 });
        await fits(t, page, "estimate-zh-390");
        await t.screenshot(page, "estimate-zh-390", { caption: "On a phone, tap the plan to see the estimate.", fullPage: false });
      }
      if (locale === "en") {
        await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd")
          VALUES ($1,$2,$3,'assistant','[]','done',$4,$5)`, [randomUUID(), run.organizationId, run.chatId, "eve-" + run.messageId, 329 * CREDIT]);
        await page.reload();
        await credits.getByText("What is left may not cover another check").waitFor();
        await credits.getByText(note, { exact: true }).waitFor();
        await t.screenshot(page, "estimate-after-approval", { caption: "The same check now costs 651 credits. The 586 left may not cover another." });
      }
      t.assert.deepEqual(page.errors, []);
      await page.close();
    }
  } finally {
    await close();
  }
}, { timeout: 180_000, billing: true });

test("goals: a visible goal follows background work through completion", async t => {
  const { ada, seed, spend, board, web, close } = await workspace(t, null);
  try {
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", ada.userId]);
    const page = await t.page(ada, { locale: "zh", viewport: { width: 1280, height: 900 } });
    const conversation = "goal-" + randomUUID();
    const plan = [{ step: "核对报名名单", done: false }, { step: "整理参会人数", done: false }];
    const id = await seed(ada, { title: "统计周五活动报名人数", conversation, board: { doneWhen: "确认参会人数", plan } });
    const talk = (await talks(page, () => t.assert.fail("no message sent"))).of(conversation);
    talk.goalId = id;
    const reply = text => talk.messages.push({ id: "reply::" + randomUUID(), role: "assistant", parts: [{ type: "text", text }], metadata: { at: new Date().toISOString() } });
    reply("我开始核对报名名单了。");
    const capture = async (name, caption) => {
      for (const viewport of [{ width: 1280, height: 900 }, PHONE]) {
        await page.setViewportSize(viewport);
        await fits(t, page, name);
        await t.screenshot(page, name + "-" + viewport.width, { caption });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
    };
    let reads = 0;
    page.on("request", req => {
      if (req.url().endsWith("/goals/" + id) || req.url().includes("/eve/v1/web?")) reads++;
    });
    await page.goto(web.url + "/goals/" + id);
    await page.getByText("我开始核对报名名单了。").waitFor({ timeout: 150_000 });
    await capture("active", "The open goal before a background check.");
    // Measure when the page requests an update independently of local route compilation.
    const refresh = page.waitForRequest(req => req.url().endsWith("/goals/" + id), { timeout: 12_000 });
    plan[0].done = true;
    await spend(id, 37);
    await board(id, { plan });
    reply("已核对名单，正在统计人数。");
    await refresh;
    await page.getByText("已核对名单，正在统计人数。").waitFor({ timeout: 12_000 });
    const facts = page.getByRole("complementary", { name: "计划和积分" });
    await facts.locator('[aria-current="step"]').getByText("整理参会人数").waitFor();
    await facts.getByText("37", { exact: true }).waitFor();
    await capture("progress", "The second step, new reply and 37 credits appear without navigation.");
    plan[1].done = true;
    await board(id, { plan, result: "周五活动共 24 人参加。" });
    await t.query("UPDATE reminder SET status='completed' WHERE id=$1", [id]);
    reply("报名名单已归档。");
    await page.getByText("周五活动共 24 人参加。").waitFor();
    await page.getByText("报名名单已归档。").waitFor();
    await page.getByText(/完成，用了 37 积分/).waitFor();
    await capture("finished", "The result and last reply on the same page after completion.");
    const stopped = reads;
    await page.waitForTimeout(6_000);
    t.assert.equal(reads, stopped, "no periodic goal or history reads after completion");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await close();
  }
}, { timeout: 420_000, billing: true });

test("goals: finishing on approval shows the complete result once", async t => {
  const ada = await t.user("Ada");
  await t.team(ada, "Paper Kite");
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
  const web = await t.stack.startWeb("goal-result", {
    ...env, NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url)),
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: join(env.WAKA_LOCAL_BLOB_DIR, "..", "goal-result.log"),
    WAKA_MODEL: "local/goals", WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: "local-only",
    WAKA_FLAG_WEB_GOALS: "1",
  }, { cleanEnv: true });
  try {
    const page = await t.page(ada, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/goals/new");
    const ask = page.getByRole("textbox", { name: "What result do you want?" });
    await ask.fill("#e2e goal-compare Compare confirmed orders by store.", { timeout: 90_000 });
    await ask.press("Enter");
    const approve = page.getByRole("button", { name: "Approve and start" });
    await approve.waitFor({ timeout: 90_000 });
    await t.screenshot(page, "approve", { caption: "The plan asks for one comparison of the two stores." });
    await approve.click();
    const log = page.getByRole("log");
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await log.getByText(/Finished /).waitFor({ timeout: 90_000 });
      await log.getByText("Confirmed orders by store.", { exact: true }).waitFor();
      if (!reload) await t.screenshot(page, "approval-result", { caption: "The approval turn finishes with the saved comparison." });
      t.assert.equal(await log.getByRole("table").count(), 1, "one comparison after approval");
      t.assert.deepEqual(await log.getByRole("cell").allInnerTexts(), ["Port", "5", "Harbor", "7"]);
    }
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });
