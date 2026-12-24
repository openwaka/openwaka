// The Goals pages: a web goal from the first sentence to its result, what a teammate shares, and goals that live in Slack.
import { randomUUID } from "node:crypto";

import { visitorPage } from "../analytics-page.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

const PHONE = { width: 390, height: 844 };
const CREDIT = 2_500;
const hours = (count) => new Date(Date.now() + count * 3_600_000).toISOString();
const days = (count) => hours(count * 24);

/** A team with an admin, Ada, and a member, Bob, on a web server that has goals in Slack and in web chat. */
async function workspace(t, env = {}) {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Paper Kite");
  const bob = await t.member(ada, team, "Bob");
  const memberOf = async (user) => (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const members = new Map([[ada, await memberOf(ada)], [bob, await memberOf(bob)]]);
  const channels = { CRESEARCH: "customer-research", CSUPPORT: "support" };
  const fake = await startFakeSlack({ teamId: "TGOALS", handleRequest: async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const fields = new URLSearchParams(body), channel = fields.get("channel"), name = channels[channel];
    const answers = {
      "conversations.info": name && { channel: { id: channel, name, is_channel: true, is_private: false, is_shared: false, is_member: true } },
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
  const web = await t.stack.startWeb("slack-configured", { ...fake.env, WAKA_FLAG_SLACK_GOALS: "1", ...env });
  return { ada, bob, team, members, seed, spend, board, web, async close() { await web.stop(); await fake.close(); } };
}

const nav = (page) => page.locator('[data-sidebar="menu"]').getByRole("link");
const goalsLink = (page) => nav(page).filter({ hasText: "Goals" });
async function fits(t, page, name) {
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits its screen`);
}

const sse = (...parts) => [...parts.map((part) => JSON.stringify(part)), "[DONE]"].map((part) => `data: ${part}\n\n`).join("");
const buttons = (id, labels) => `\n\n${labels.map((label, i) => `${i + 1}. ${label}`).join("\n")}\n\n<!--waka-answers:${encodeURIComponent(JSON.stringify([id, ...labels.map((_, i) => "o" + i)]))}-->`;
const question = (id, text, options) => text + buttons(id, options);
const approval = (id, lines) => lines.join("  \n") + buttons(id, ["Approve", "Deny"]);
const batch = (id, heading, rows) => `<!--waka-batch:session.${id}-->\n${heading}\n${rows.map((row) => `- ${row}`).join("\n")}` + buttons(id, ["Approve", "Deny"]);
/** The card as the goal tool and the web channel write it (lib/goal-plan.ts, agent/channels/web.ts). */
const planCard = (id, { title, cap, doneWhen, steps, accounts = [] }) => `<!--waka-goal:session.${id}-->  \n` + approval(id, ["Start this goal?", title, `Credit cap · ${cap}`, `Done when · ${doneWhen}`, "Plan",
  ...steps.map((step, i) => `${i + 1}. ${step}`), "Automatic checks can only use accounts approved for this goal.", ...accounts]);

/**
 * Waka behind /eve/v1/web, as the page meets it: a history per conversation and a streamed reply to each message.
 * `answer` gets the message and returns what Waka writes, so a test can change the goal in the database in between.
 * It returns null for a click the server refuses, which leaves nothing in the history.
 * A click or the words under a card go on with the turn that asked. What a check writes has no message in its ID, so neither has what
 * follows an answer to it. While the goal is `paused`, words are a message of their own.
 */
async function talks(page, answer) {
  const all = new Map();
  const of = (id) => all.get(id) ?? all.set(id, { messages: [] }).get(id);
  await page.route("**/eve/v1/web**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      const { messages, goalId, running } = of(new URL(request.url()).searchParams.get("conversation") ?? "chat");
      return route.fulfill({ json: { messages, ...(goalId && { goalId }), ...(running && { running: { messageId: running, elapsedMs: 1_000 } }) } });
    }
    const body = request.postDataJSON(), message = body.messages.at(-1), talk = of(body.id);
    const said = message.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
    talk.messages.push({ ...message, metadata: { at: new Date().toISOString() } });
    talk.running = message.id;
    const text = await answer({ said, metadata: message.metadata, conversation: body.id, talk });
    if (text === null) {
      talk.messages.pop();
      delete talk.running;
      return route.fulfill({ status: 409 });
    }
    const card = /^\[waka:answer:([^\]]+)\]/.exec(said)?.[1] ?? (talk.paused ? undefined : message.metadata?.open);
    const check = talk.messages.some(({ id, parts }) => card && id.startsWith("reply::") && parts[0].text.includes(encodeURIComponent(`["${card}"`)));
    const id = `reply:${check ? "" : encodeURIComponent(message.id)}:${talk.messages.length}`;
    talk.messages.push({ id, role: "assistant", parts: [{ type: "text", text }], metadata: { at: new Date().toISOString() } });
    delete talk.running;
    await route.fulfill({
      headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
      body: sse({ type: "start", messageId: id }, { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: text }, { type: "text-end", id: "t" }, { type: "finish" }),
    }).catch(() => undefined);
  });
  return { of, all };
}

test("goals: from the first sentence to the result", async (t) => {
  const { ada, bob, seed, spend, board, web, close } = await workspace(t, { WAKA_FLAG_WEB_GOALS: "1" });
  try {
    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    const PLAN = { title: "Book ten café interviews", cap: 3000, doneWhen: "Ten interviews have a confirmed time", steps: ["Pick 30 cafés", "Write the invitation", "Invite in batches", "Fill the open slots"] };
    const sent = [];
    let goalId, approvedInHistory, pausedElsewhere = false;
    const conversations = await talks(page, async ({ said, metadata, conversation, talk }) => {
      sent.push({ said, metadata });
      if (said.startsWith("Book ten")) return question("which", "Which customers should I ask? I found two groups.", ["Bought twice", "Everyone"]);
      if (said.startsWith("[waka:answer:which]")) return planCard("plan-1", PLAN);
      if (said === "Leave out the last step") return planCard("plan-2", { ...PLAN, steps: PLAN.steps.slice(0, 3), accounts: ["gmail · ada@paperkite.example"] });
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
      if (said.startsWith("Raise the cap")) return approval("raise", ["Change this goal’s credit cap?", PLAN.title, "Credit cap · 5000"]);
      if (said.startsWith("[waka:answer:raise]")) return "The cap stays as it is.";
      return `Noted: ${said}`;
    });
    const setStatus = (status) => t.query("UPDATE reminder SET status=$2 WHERE id=$1", [goalId, status]);
    const main = page.getByRole("main");
    const box = page.getByRole("textbox", { name: "Message Waka" });
    const facts = page.getByRole("complementary", { name: "Plan and credits" });
    const lead = page.locator("[data-lead]");
    const event = (name, match = {}) => t.waitFor(() => t.posthog.events.find((item) => item.event === name && Object.entries(match).every(([key, value]) => item.properties[key] === value)), { message: name });

    // The empty list is where the first goal begins. An example fills the box.
    await page.goto(web.url + "/goals");
    const ask = page.getByRole("textbox", { name: "What result do you want?" });
    await ask.waitFor({ timeout: 90_000 });
    t.assert.equal(await page.getByRole("button", { name: "Create" }).isDisabled(), true);
    await t.screenshot(page, "new-goal", { caption: "The first goal begins with one question." });
    await page.getByRole("button", { name: /^Collect 3 overdue invoices/ }).click();
    t.assert.match(await ask.inputValue(), /^Collect 3 overdue invoices/);
    t.assert.equal(await ask.evaluate((element) => element === document.activeElement), true);
    await ask.fill("Book ten café interviews by January 15");
    await ask.press("Enter");

    // The talk has an address of its own, and comes back after a reload.
    await main.getByText("Which customers should I ask?").waitFor({ timeout: 30_000 });
    t.assert.equal(new URL(page.url()).pathname, "/goals/new");
    const [conversation] = [...conversations.all.keys()].filter((id) => id !== "chat");
    t.assert.match(conversation, /^goal-[A-Za-z0-9_-]{24,}$/);
    await page.reload();
    await main.getByText("Which customers should I ask?").waitFor({ timeout: 30_000 });
    await main.getByText("Book ten café interviews by January 15").waitFor();
    await main.getByRole("button", { name: "Bought twice" }).click();

    // The plan is a card. A message changes it, and the first one is gone.
    const card = page.locator("[data-slot=goal-plan-card]");
    await card.getByRole("heading", { name: PLAN.title }).waitFor({ timeout: 30_000 });
    t.assert.deepEqual(await card.getByRole("listitem").allInnerTexts(), [...PLAN.steps, PLAN.doneWhen]);
    await card.getByText("Automatic checks use only accounts you approve for this goal.").waitFor();
    await page.getByRole("textbox", { name: "Message Waka" }).or(page.locator("textarea[name=message]")).first().fill("Leave out the last step");
    await page.keyboard.press("Enter");
    await t.waitFor(async () => await card.getByRole("listitem").count() === 4, { message: "the new plan" });
    t.assert.deepEqual(sent.at(-1).metadata, { open: "plan-1" }, "words name the card they were written under");
    t.assert.equal(await card.count(), 1);
    t.assert.equal(await page.getByText("Fill the open slots").count(), 0);
    await card.getByText("ada@paperkite.example").waitFor();
    t.assert.equal(await card.getByText("None yet").count(), 0);

    // The cap on the card is the cap that is approved. The goal gets its page without a reload.
    const cap = card.getByRole("textbox", { name: "Credit cap" });
    t.assert.equal(await cap.inputValue(), "3,000");
    await cap.fill("2.5");
    await card.getByRole("button", { name: "Approve and start" }).click();
    await card.getByRole("alert").waitFor();
    t.assert.equal(await cap.evaluate((element) => element === document.activeElement), true, "a wrong cap keeps the focus");
    await cap.fill("2,500");
    await t.screenshot(page, "plan-card", { caption: "The plan, its terms and two actions." });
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
    await main.getByText("You approved the plan with a cap of 2,500 credits").waitFor();
    t.assert.equal(await facts.getByText("0 / 2,500").count(), 1);
    t.assert.equal(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("waka:new-goal:"))), false, "the next new goal is another talk");
    await t.screenshot(page, "goal-started", { caption: "The same conversation, now with its plan beside it." });

    // A question leads the page and is answered there. The menu counts what waits.
    const talk = conversations.of(conversation);
    const waiting = goalsLink(page).getByLabel("1 goal is waiting for you");
    t.assert.equal(await waiting.count(), 0);
    talk.messages.push({ id: "reply::session:saturday", role: "assistant", metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text: question("saturday", "Robin can only do Saturday. Should I say yes? You wanted weekdays only.", ["Say yes", "Ask for a weekday"]) }] });
    await board(goalId, {
      progress: "6 of 10 interviews booked. Five cafés have not replied.", waitingFor: "Robin can only do Saturday. Should I say yes?", waitingSince: hours(-2),
      plan: PLAN.steps.slice(0, 3).map((step, i) => ({ step, done: i < 1 })), log: [{ at: new Date().toISOString(), text: "Interview 6 booked: Tess, January 6" }],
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
    await lead.filter({ hasText: /^Robin can only do Saturday\. Should I say yes\?$/ }).waitFor({ timeout: 30_000 });
    await main.getByText("Interview 6 booked: Tess, January 6").waitFor();
    await facts.getByText("Continues when you decide").waitFor();
    await t.screenshot(page, "question", { caption: "The open question leads, with its answers under it." });
    const answers = main.getByRole("button", { name: /^(Say yes|Ask for a weekday)$/ });
    const pause = main.getByRole("button", { name: "Pause", exact: true });
    const resume = main.getByRole("button", { name: "Resume" });
    t.assert.equal(await answers.count(), 2);
    await pause.click();
    await main.getByText("Paused. Resume the goal to decide: Robin can only do Saturday. Should I say yes?").waitFor();
    t.assert.equal(await answers.count(), 0, "a paused goal takes no answer");
    await resume.click();
    await lead.filter({ hasText: /^Robin can only do Saturday/ }).waitFor();
    await main.getByRole("button", { name: "Say yes" }).focus();
    await page.keyboard.press("Enter");

    // The answer leads to a card. It is read, approved and becomes one line.
    await lead.filter({ hasText: "Send this email?" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await lead.evaluate((element) => element === document.activeElement), true, "focus goes to what leads next");
    await main.getByText("robin@harbor.example").waitFor();
    await main.getByRole("textbox", { name: "Message Waka" }).or(page.getByPlaceholder("Say what to change")).first().waitFor();
    await t.screenshot(page, "approval", { caption: "The email as it will go out." });

    // While the goal is paused the card can be read, not answered. It is the same card once the goal goes on.
    const choices = main.getByRole("button", { name: /^(Approve|Deny)$/ });
    const held = main.getByText("Paused. Resume the goal to decide: Send this email?");
    t.assert.equal(await choices.count(), 2);
    await pause.click();
    await held.waitFor();
    t.assert.equal(await choices.count(), 0, "a paused goal takes no approval");
    await main.getByText("robin@harbor.example").waitFor();
    t.assert.equal(await main.getByText("No longer open").count(), 0, "the card is not closed");
    t.assert.equal(await page.getByPlaceholder("Say what to change").count(), 0);
    await t.screenshot(page, "approval-paused", { caption: "A paused goal keeps its card readable and takes no decision." });
    await resume.click();
    await lead.filter({ hasText: "Send this email?" }).waitFor();
    t.assert.equal(await choices.count(), 2);

    // Paused elsewhere, the click is refused. The page finds out why instead of showing an error, and the card is not used up.
    pausedElsewhere = true;
    await choices.first().click();
    await held.waitFor();
    await t.waitFor(async () => await main.getByText("You approved: Send this email").count() === 0, { message: "the refused click to be taken back" });
    t.assert.equal(await choices.count(), 0);
    t.assert.equal(await main.getByRole("alert").count(), 0);
    await main.getByText("robin@harbor.example").waitFor();
    await resume.click();
    await main.getByRole("button", { name: "Approve", exact: true }).click();
    await main.getByText("You approved: Send this email").waitFor();
    await main.getByText("Sent. The time is in your calendar.").waitFor();
    await lead.filter({ hasText: "6 of 10 interviews booked" }).waitFor();
    await t.waitFor(async () => await waiting.count() === 0, { message: "the menu count to go" });
    t.assert.equal(await main.getByText("robin@harbor.example").count(), 0);
    await main.getByRole("button", { name: "Show details" }).click();
    await main.getByText("robin@harbor.example").waitFor();
    await main.getByRole("button", { name: "Hide details" }).click();

    // A message is part of the conversation, below what stands.
    await box.fill("Weekdays are better");
    await box.press("Enter");
    await main.getByText("Noted: Weekdays are better").waitFor();
    t.assert.equal(sent.at(-1).metadata, undefined, "no card is open, so the words name none");

    // Back after four days: how long, how far, and what happened by day. Writing brings the conversation back.
    const log = [{ at: days(-6), text: "Interview 3 booked" }, { at: days(-3), text: "Interview 4 booked" }, { at: days(-2), text: "Interview 5 booked" }, { at: hours(-0.1), text: "Interview 6 booked" }];
    await board(goalId, { log });
    for (const message of talk.messages) message.metadata.at = days(-6);
    await page.goto(web.url + "/goals");
    await main.getByRole("link", { name: new RegExp(PLAN.title) }).waitFor();
    await page.evaluate(([id, at]) => localStorage.setItem("waka:goal-visit:" + id, at), [goalId, days(-4)]);
    await main.getByRole("link", { name: new RegExp(PLAN.title) }).click();
    await page.getByRole("heading", { name: "4 days away, 3 updates" }).waitFor({ timeout: 30_000 });
    await main.getByText("When you were last here: Interview 3 booked").waitFor();
    for (const text of ["Interview 4 booked", "Interview 5 booked", "Interview 6 booked"]) await main.getByText(text, { exact: true }).waitFor();
    await t.screenshot(page, "back-after-days", { caption: "What happened while the member was away." });
    await box.fill("Thanks");
    await box.press("Enter");
    await page.getByRole("heading", { name: "4 days away, 3 updates" }).waitFor({ state: "detached" });
    await main.getByText("Noted: Thanks").waitFor();
    await page.reload();
    await facts.waitFor({ timeout: 30_000 });
    t.assert.equal(await page.getByRole("heading", { name: /days away/ }).count(), 0, "a visit counts once");

    // Pause and resume, and stop asks first. Escape closes the question.
    await pause.click();
    await main.getByText("Nothing happens until you resume it.").waitFor();
    t.assert.deepEqual(await t.query('SELECT status FROM reminder WHERE id=$1', [goalId]), [{ status: "paused" }]);
    await resume.click();
    await pause.waitFor();
    await main.getByRole("button", { name: "Stop", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText(`Stop “${PLAN.title}”?`).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    t.assert.deepEqual(await t.query('SELECT status FROM reminder WHERE id=$1', [goalId]), [{ status: "active" }]);

    // Everyone in the team, after one question that says what they get. And back.
    const teammate = await t.page(bob, { viewport: { width: 1440, height: 900 } });
    await teammate.goto(`${web.url}/goals/${goalId}`);
    await teammate.getByText("Goal not found").waitFor({ timeout: 60_000 });
    await facts.getByRole("radio", { name: /Whole team/ }).click();
    await dialog.getByText("What counts as done, the chat and what Waka asks you").waitFor();
    t.assert.equal(await page.locator("aside input[value=personal]").isChecked(), true, "nothing changes before the answer");
    await t.screenshot(page, "share", { caption: "Sharing says exactly what others will see.", fullPage: false });
    await dialog.getByRole("button", { name: "Show it to the team" }).click();
    await t.waitFor(async () => facts.getByRole("radio", { name: /Whole team/ }).isChecked(), { message: "the goal to be shared" });
    await board(goalId, { waitingFor: "Is 40 minutes fine?", waitingSince: hours(-1) });
    await teammate.goto(web.url + "/goals");
    const shared = teammate.getByRole("region", { name: "Team" }).getByRole("link", { name: new RegExp(PLAN.title) });
    await shared.waitFor({ timeout: 30_000 });
    await shared.getByText(/^Ada · /).waitFor();
    t.assert.equal(await goalsLink(teammate).getByLabel(/waiting for you/).count(), 0, "it waits for its owner only");
    await shared.click();
    const other = teammate.getByRole("main");
    await other.getByText("Ada’s goal").waitFor({ timeout: 30_000 });
    await other.getByRole("heading", { name: "6 of 10 interviews booked" }).waitFor();
    await other.getByText("Continues when Ada decides").waitFor();
    await other.getByText("Waiting for an answer", { exact: true }).waitFor();
    for (const secret of ["Is 40 minutes fine?", PLAN.doneWhen, "Weekdays are better", "Interview 5 booked"]) t.assert.equal(await other.getByText(secret).count(), 0, secret);
    t.assert.equal(await other.getByRole("textbox").count(), 0);
    t.assert.deepEqual(await other.getByRole("button").allInnerTexts(), [], "a member controls nothing on it");
    await t.screenshot(teammate, "team-goal", { caption: "A teammate’s goal reads as a report." });
    await board(goalId, { waitingFor: null, waitingSince: null });
    await facts.getByRole("radio", { name: /Only me/ }).click();
    await t.waitFor(async () => (await t.query("SELECT visibility FROM reminder WHERE id=$1", [goalId]))[0].visibility === "personal", { message: "the goal to be private again" });
    await teammate.reload();
    await teammate.getByText("Goal not found").waitFor({ timeout: 30_000 });

    // At its cap the goal stops, says so where one writes, and goes on with a higher one.
    await spend(goalId, 2_500);
    await t.query("UPDATE reminder SET status='paused', \"nextRunAt\"=NULL WHERE id=$1", [goalId]);
    await page.reload();
    await lead.filter({ hasText: "2,500 credits used, so it stops here" }).waitFor({ timeout: 30_000 });
    const raise = main.getByRole("textbox", { name: "Credit cap" });
    t.assert.equal(await raise.inputValue(), "3,400");
    await raise.fill("2500");
    await main.getByRole("button", { name: "Raise cap and continue" }).click();
    await main.getByText("Enter a whole number above 2,500.").waitFor();
    await t.screenshot(page, "cap-reached", { caption: "The cap is raised right where the goal stopped." });
    // A card the member asked for is not a check's, so it is answered while the goal rests.
    await box.fill("Raise the cap to 5,000");
    await box.press("Enter");
    await lead.filter({ hasText: "Change this goal’s credit cap?" }).waitFor();
    t.assert.equal(await choices.count(), 2);
    await main.getByRole("button", { name: "Deny", exact: true }).click();
    await main.getByText("The cap stays as it is.").waitFor();
    await lead.filter({ hasText: "2,500 credits used, so it stops here" }).waitFor();
    await raise.fill("4000");
    await raise.press("Enter");
    await facts.getByText("2,500 / 4,000").waitFor();
    await lead.filter({ hasText: "6 of 10 interviews booked" }).waitFor();
    t.assert.deepEqual(await t.query('SELECT status,"capMicros"::int8::text AS cap FROM reminder WHERE id=$1', [goalId]), [{ status: "active", cap: String(4000 * CREDIT) }]);

    // "Approve" can be typed too. While the goal is paused it is only a message, and the page claims no approval.
    for (const [status, outcome] of [["active", "You approved: Invite two more cafés"], ["paused", "No longer open: Invite two more cafés"]]) {
      talk.messages.push({ id: "reply::session:invite", role: "assistant", metadata: { at: new Date().toISOString() }, parts: [{ type: "text", text: approval("invite", ["Invite two more cafés?"]) }] });
      await setStatus(status);
      talk.paused = status === "paused";
      await page.reload();
      await main.getByText(/Invite two more cafés\?$/).first().waitFor({ timeout: 30_000 });
      await box.or(page.locator("textarea[name=message]")).first().fill("Approve");
      await page.keyboard.press("Enter");
      await main.getByText("Noted: Approve").waitFor();
      await main.getByText(outcome).waitFor();
      t.assert.equal(sent.at(-1).metadata.open, "invite");
      t.assert.equal(await main.getByText(/^You approved: Invite/).count(), status === "active" ? 1 : 0, status);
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
        if (status === "cancelled") {
          await main.getByRole("heading", { name: "6 of 10 interviews booked" }).waitFor({ timeout: 30_000 });
          await main.getByRole("button", { name: /Interview 6 booked/ }).click();
        }
        await main.getByText(title).first().waitFor({ timeout: 30_000 });
        const open = await decide.count();
        t.assert.ok(status === "active" ? open >= 2 : open === 0, `${title}, ${status}: ${open} buttons to decide`);
        await t.screenshot(page, `card-${status}`, { caption: `A check’s card while the goal is ${status}.` });
      }
      talk.messages.pop();
    }

    // Done: the result leads the page and nothing is left to control.
    const result = "Ten interviews are booked.\n\n| When | Who |\n| --- | --- |\n| December 29, 10:00 | Tess |\n| January 9, 14:00 | Robin |";
    await board(goalId, { result, plan: PLAN.steps.slice(0, 3).map((step) => ({ step, done: true })), log: [...log, { at: new Date().toISOString(), text: result }] });
    await t.query("UPDATE reminder SET status='completed', \"nextRunAt\"=NULL, \"updatedAt\"=now() WHERE id=$1", [goalId]);
    await page.reload();
    await lead.filter({ hasText: "Ten interviews are booked" }).waitFor({ timeout: 30_000 });
    await main.getByRole("cell", { name: "Robin" }).waitFor();
    await main.getByText(/Finished .*, 2,500 credits used/).waitFor();
    for (const name of ["Pause", "Stop", "Resume", "Change cap"]) t.assert.equal(await main.getByRole("button", { name, exact: true }).count(), 0, name);
    t.assert.equal(await box.count(), 1, "one can still ask about it");
    await t.screenshot(page, "done", { caption: "The result leads the page of a goal that is done." });

    // A new goal is another talk. Starting over drops it.
    await page.goto(web.url + "/goals");
    await main.getByRole("link", { name: "New goal" }).click();
    await ask.fill("Hire a support person");
    await page.getByRole("button", { name: "Create" }).click();
    await main.getByText("Noted: Hire a support person").waitFor();
    await main.getByRole("button", { name: "Start over" }).click();
    await ask.waitFor();
    t.assert.equal(await ask.inputValue(), "");
    t.assert.equal(await main.getByText("Noted: Hire a support person").count(), 0);

    // Each fact is counted, without a word of the goal.
    await event("waka_goal_draft_opened", { resumed: false });
    await event("waka_goal_draft_opened", { resumed: true });
    await event("waka_goal_draft_started");
    await event("waka_goal_plan_decided", { decision: "approved", cap_changed: true, surface: "goal" });
    await event("waka_goal_answered", { kind: "question", method: "button" });
    await event("waka_goal_answered", { kind: "approval", method: "button" });
    await event("waka_goal_changed", { action: "visibility" });
    t.assert.doesNotMatch(JSON.stringify(t.posthog.events.filter((item) => item.event.startsWith("waka_goal"))), /café|Robin|harbor|Saturday|Weekdays/);
    for (const each of [page, teammate]) t.assert.deepEqual(each.errors.filter((error) => !error.includes("404")), []);
  } finally {
    await close();
  }
}, { timeout: 200_000, billing: true });

test("goals: Slack goals, a teammate's goal, phones and languages", async (t) => {
  const { ada, bob, team, members, seed, web, close } = await workspace(t);
  const shot = async (page, name, caption, options) => {
    await fits(t, page, name);
    await t.screenshot(page, name, { caption, ...options });
  };
  try {
    const page = await t.page(ada, { timezoneId: "UTC" });
    const main = page.getByRole("main");
    const facts = page.getByRole("complementary", { name: "Plan and credits" });
    const lead = page.locator("[data-lead]");
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow" }).click();
    await goalsLink(page).waitFor({ timeout: 60_000 });
    t.assert.deepEqual((await nav(page).allTextContents()).slice(0, 3), ["Chat", "Goals", "Chat apps"]);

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
    const capped = await seed(ada, {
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
        doneWhen: "PRIVATE condition", progress: "14 pages checked, 9 to go", log: [{ at: hours(-4), text: "PRIVATE log entry" }],
        plan: Array.from({ length: 12 }, (_, i) => ({ step: `Step number ${i + 1}`, done: i < 6 })),
      },
    });
    const source = randomUUID();
    await t.query(`INSERT INTO event_source (id,"organizationId",kind,name,"appTriggerId","appTriggerConfig","ownerMemberId")
      VALUES ($1,$2,'app','Gmail · ada@paperkite.example','gmail.on_message_received','{}',$3)`, [source, team.id, members.get(ada)]);
    await t.query(`INSERT INTO event_handler (id,"organizationId","sourceId","reminderId",title,instruction,match)
      VALUES ($1,$2,$3,$4,'Invoices','Continue the goal.','{"threadId":["secret-thread"]}')`, [randomUUID(), team.id, source, invoices]);

    // The list, in order: what waits, the rest of mine, the team's, and what ended.
    await page.getByRole("button", { name: "Skip for now" }).click();
    await goalsLink(page).click();
    await page.getByRole("heading", { name: "1 goal is waiting for you", level: 1 }).waitFor({ timeout: 60_000 });
    const rows = main.getByRole("listitem");
    const listed = (await rows.allInnerTexts()).map((text) => text.replaceAll(/\s*\n\s*/g, " | "));
    for (const [index, parts] of [
      [0, ["Approve the follow-up email to the 12 people", "Book ten customer interviews, waiting for 3 hours", "Answer"]],
      [1, ["Collect the overdue invoices", "6 of 9 invoices paid", "Checks"]],
      [2, ["Compare office suppliers", "3 of 5 quotes received", "Paused"]],
      [3, ["Launch the new website", "Bob · 14 pages checked, 9 to go", "Checks"]],
      [4, ["Launch the new help center", "Finished"]],
      [5, ["Find a venue for the offsite", "Stopped"]],
    ]) for (const part of parts) t.assert.ok(listed[index].includes(part), `${part} in ${listed[index]}`);
    t.assert.equal(listed.length, 6);
    t.assert.deepEqual(await main.getByRole("region").evaluateAll((all) => all.map((each) => each.querySelector("h2")?.textContent)), ["Team", "Ended"]);
    t.assert.match(await page.getByRole("link", { name: "Open Slack" }).getAttribute("href"), /^https:\/\/slack\.com\/app_redirect\?app=AE2E/);
    t.assert.equal(await page.getByRole("link", { name: "New goal" }).count(), 0, "goals in web chat are off for this team");
    await goalsLink(page).getByLabel("1 goal is waiting for you").waitFor();
    await shot(page, "list", "What waits comes first, then the member’s other goals, the team’s, and what ended.");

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
    await lead.filter({ hasText: "Approve the follow-up email" }).waitFor({ timeout: 60_000 });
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
    t.assert.equal(await main.getByText("6 of 9 invoices paid").count(), 1, "progress that leads is not a line of the log too");
    t.assert.match(await main.locator("time").last().innerText(), /^[A-Z][a-z]{2} \d+$/, "it keeps the day it was written");
    await shot(page, "slack-in-progress", "What happened by day, where it stands, and the plan beside it.");
    await main.getByRole("button", { name: "Pause" }).click();
    await main.getByRole("button", { name: "Resume" }).waitFor();
    t.assert.deepEqual(await t.query('SELECT status,"nextRunAt" FROM reminder WHERE id=$1', [invoices]), [{ status: "paused", nextRunAt: null }]);
    await main.getByRole("button", { name: "Resume" }).click();
    await main.getByRole("button", { name: "Pause" }).waitFor();
    await main.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await main.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("alertdialog").getByText("You can’t resume it later.").waitFor();
    await page.getByRole("button", { name: "Stop goal" }).click();
    await main.getByText(/Stopped .*, 60 credits used/).waitFor();
    for (const name of ["Pause", "Resume", "Stop", "Change cap"]) t.assert.equal(await main.getByRole("button", { name, exact: true }).count(), 0);

    // At its cap a goal goes on with a higher one.
    await page.goto(`${web.url}/goals/${capped}`);
    await main.getByRole("textbox", { name: "Credit cap" }).fill("400");
    await main.getByRole("button", { name: "Raise cap and continue" }).click();
    await facts.getByText("200 / 400").waitFor();
    await main.getByRole("button", { name: "Pause" }).waitFor();

    await page.goto(`${web.url}/goals/${help}`);
    await lead.filter({ hasText: "Help center is live" }).waitFor();
    t.assert.equal(await main.getByText("48 articles").evaluate((element) => element.tagName), "STRONG");
    t.assert.equal(await main.getByText("## Help center").count(), 0, "the history does not repeat the result");
    await shot(page, "slack-done", "A finished goal starts with its result.");

    // A teammate's goal: a report. An admin can change its cap, and nothing else.
    await page.goto(`${web.url}/goals/${website}`);
    await main.getByText("Bob’s goal").waitFor({ timeout: 30_000 });
    await main.getByText("5 earlier steps done").click();
    t.assert.equal(await main.getByRole("listitem").filter({ hasText: "Step number" }).count(), 12);
    t.assert.doesNotMatch(await main.innerText(), /PRIVATE/);
    t.assert.equal(await main.getByRole("textbox").count(), 0);
    t.assert.deepEqual((await main.getByRole("button").allInnerTexts()).filter(Boolean), ["Change cap"]);
    await main.getByRole("button", { name: "Change cap" }).click();
    await cap.fill("900");
    await page.keyboard.press("Enter");
    await main.getByText("215 / 900").waitFor();
    await shot(page, "team-goal", "What a teammate shares, for an admin.");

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

    // Without goals in web chat, someone with none learns how to start one in Slack.
    await t.query('UPDATE reminder SET visibility=\'personal\', "createdByUserId"=$2 WHERE id=$1', [website, ada.userId]);
    const empty = await t.page(bob);
    await empty.goto(web.url + "/goals");
    await empty.getByText("Give Waka a goal in Slack").waitFor({ timeout: 60_000 });
    await shot(empty, "empty-slack", "What a goal is, and a message to copy into Slack.");
    await empty.getByRole("button", { name: "Copy" }).click();
    await empty.getByText("Copied", { exact: true }).waitFor();
    await t.query('UPDATE reminder SET visibility=\'org\', "createdByUserId"=$2 WHERE id=$1', [website, bob.userId]);

    // A phone: the plan folds into one line that opens over the conversation.
    await t.query("UPDATE reminder SET status='active',\"nextRunAt\"=$2 WHERE id=$1", [invoices, hours(44)]);
    const phone = await t.page(ada, { viewport: PHONE, timezoneId: "UTC" });
    const small = phone.getByRole("main");
    await phone.goto(web.url + "/goals");
    await small.getByRole("link", { name: /Approve the follow-up email/ }).waitFor({ timeout: 30_000 });
    await shot(phone, "list-390", "The list on a phone.");
    await phone.getByRole("button", { name: "Toggle Sidebar" }).or(phone.getByLabel("1 goal is waiting for you")).first().waitFor();
    await phone.goto(`${web.url}/goals/${interviews}`);
    const fold = small.getByRole("button", { name: /Follow up with people who have not replied/ });
    await fold.waitFor({ timeout: 30_000 });
    await shot(phone, "slack-waiting-390", "The question leads. The plan is one line above it.");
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
