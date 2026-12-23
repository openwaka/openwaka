// The Goals page: a member's own Slack goals in every state, and what they can change there. Goals start in Slack, so they are seeded.
import { randomUUID } from "node:crypto";

import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

const PHONE = { width: 390, height: 844 };
const CREDIT = 2_500;
const hours = (count) => new Date(Date.now() + count * 3_600_000).toISOString();

test("goals: list, answer, pause, change the cap and stop", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Paper Kite");
  const bob = await t.member(ada, team, "Bob");
  const memberOf = async (user) => (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const members = new Map([[ada, await memberOf(ada)], [bob, await memberOf(bob)]]);

  let thread = 0;
  async function seed(user, { title, channel, status = "active", board, next = null, cap = 500, spent = 0, ended = 0 }) {
    const [chat, id] = [randomUUID(), randomUUID()];
    await t.query('INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [chat, team.id, "slack", `${channel}:1700000000.${String(++thread).padStart(6, "0")}`, channel.startsWith("D") ? "p2p" : "group", members.get(user)]);
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
        kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'once',date_trunc('minute',now()),'conversation','UTC',now()+$12*interval '1 second',$13)`,
    [id, team.id, user.userId, chat, title, board.doneWhen, cap * CREDIT, JSON.stringify({ log: [], ...board }), status, next,
      channel.startsWith("D") ? "personal" : "org", -thread, hours(-ended)]);
    if (spent) {
      const turn = randomUUID();
      await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd") VALUES
        ($1,$2,$3,'user','[]',NULL,$1,NULL), ('eve-'||$1,$2,$3,'user','[]',NULL,'eve-'||$1,NULL), ($4,$2,$3,'assistant','[]','done','eve-'||$1,$5)`,
      [turn, team.id, chat, randomUUID(), spent * CREDIT]);
      await t.query('INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","messageId") VALUES ($1,$2,now(),$3)', [randomUUID(), id, turn]);
    }
    return id;
  }

  const channels = { CRESEARCH: "customer-research", CSUPPORT: "support" };
  const fake = await startFakeSlack({ teamId: "TGOALS", handleRequest: async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const fields = new URLSearchParams(body), channel = fields.get("channel");
    const name = channels[channel];
    const answers = {
      "conversations.info": name && { channel: { id: channel, name, is_channel: true, is_private: false, is_shared: false, is_member: true } },
      "conversations.list": { channels: [] },
      "chat.getPermalink": { permalink: `https://paperkite.slack.com/archives/${channel}/p${fields.get("message_ts")?.replace(".", "")}` },
    };
    const data = answers[req.url.split("/").at(-1)];
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: Boolean(data), ...data }));
  } });
  let web;
  const shot = async (page, name, caption, options) => {
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits its screen`);
    await t.screenshot(page, name, { caption, ...options });
  };
  const nav = (page) => page.locator('[data-sidebar="menu"]').getByRole("link");
  const state = (page, name) => page.getByRole("main").getByText(name, { exact: true });
  try {
    web = await t.stack.startWeb("slack-configured", { ...fake.env, WAKA_FLAG_SLACK_GOALS: "1" });
    const page = await t.page(ada);
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await nav(page).filter({ hasText: "Goals" }).count(), 0, "no Goals without Slack or a goal");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await nav(page).filter({ hasText: "Goals" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual((await nav(page).allTextContents()).slice(0, 3), ["Chat", "Goals", "Chat apps"]);

    const interviews = await seed(ada, {
      title: "Book ten customer interviews", channel: "CRESEARCH", next: hours(20), spent: 142,
      board: {
        doneWhen: "Ten customer interviews about reports are confirmed by January 15.",
        plan: [{ step: "Pick customers who use reports often", done: true }, { step: "Send the first emails", done: true },
          { step: "Follow up with people who have not replied", done: false }, { step: "Book the remaining interviews", done: false }],
        progress: "7 of 10 interviews booked", waitingFor: "Approve the follow-up email to the 12 people who have not replied.",
        log: [{ at: hours(-70), text: "Found 42 customers who use reports often" }, { at: hours(-46), text: "Sent the first 15 emails" },
          { at: hours(-3), text: "7 of 10 interviews booked" }],
      },
    });
    const invoices = await seed(ada, {
      title: "Collect the overdue invoices", channel: "DADA", next: hours(44), spent: 60, cap: 300,
      board: {
        doneWhen: "All nine overdue invoices are paid or have an agreed date.",
        plan: [{ step: "List the overdue invoices", done: true }, { step: "Remind each customer", done: false }, { step: "Agree on dates with the rest", done: false }],
        progress: "6 of 9 invoices paid", log: [{ at: hours(-26), text: "Listed 9 overdue invoices" }, { at: hours(-2), text: "6 of 9 invoices paid" }],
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
    const source = randomUUID();
    await t.query(`INSERT INTO event_source (id,"organizationId",kind,name,"appTriggerId","appTriggerConfig","ownerMemberId")
      VALUES ($1,$2,'app','Gmail · ada@paperkite.example','gmail.on_message_received','{}',$3)`, [source, team.id, members.get(ada)]);
    await t.query(`INSERT INTO event_handler (id,"organizationId","sourceId","reminderId",title,instruction,match)
      VALUES ($1,$2,$3,$4,'Interviews','Continue the goal.','{"threadId":["secret-thread"]}')`, [randomUUID(), team.id, source, interviews]);

    // The list, in order.
    await nav(page).filter({ hasText: "Goals" }).click();
    await page.getByRole("heading", { name: "Goals", level: 1 }).waitFor({ timeout: 60_000 });
    const rows = page.getByRole("main").getByRole("listitem");
    await rows.first().waitFor({ timeout: 60_000 });
    const listed = (await rows.allInnerTexts()).map((text) => text.replaceAll(/\s*\n\s*/g, " | "));
    for (const [index, parts] of [
      [0, ["Book ten customer interviews", "7 of 10 interviews booked", "Next check", "#customer-research", "Waiting for you"]],
      [1, ["Collect the overdue invoices", "Direct message", "In progress"]],
      [2, ["Compare office suppliers", "3 of 5 quotes received", "Paused"]],
      [3, ["Launch the new help center", "Finished", "#support", "Done"]],
      [4, ["Find a venue for the offsite", "Stopped"]],
    ]) for (const part of parts) t.assert.ok(listed[index].includes(part), `${part} in ${listed[index]}`);
    t.assert.equal(listed.length, 5);
    t.assert.match(await page.getByRole("link", { name: "Open Slack" }).getAttribute("href"), /^https:\/\/slack\.com\/app_redirect\?app=AE2E/);
    await shot(page, "list", "Goals follows Chat in the menu. Unfinished goals come first.");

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

    // A goal that waits for its creator, opened with the keyboard.
    await rows.first().getByRole("link").focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("region", { name: "Waiting for you" });
    await panel.waitFor({ timeout: 60_000 });
    await panel.getByText("Approve the follow-up email").waitFor();
    const permalink = "https://paperkite.slack.com/archives/CRESEARCH/p1700000000000001";
    t.assert.equal(await panel.getByRole("link", { name: "Answer in Slack" }).getAttribute("href"), permalink);
    t.assert.equal(await page.getByRole("link", { name: "Open in Slack" }).getAttribute("href"), permalink);
    await page.getByText("142 of 500 used").waitFor();
    await page.getByText("A reply to an email (Gmail · ada@paperkite.example)").waitFor();
    t.assert.equal(await page.locator('[aria-current="step"]').innerText(), "Follow up with people who have not replied");
    t.assert.doesNotMatch(await page.getByRole("main").innerText(), /CRESEARCH|TGOALS|secret-thread/);
    await shot(page, "detail-waiting", "What Waka needs comes first. Approvals stay in Slack.");

    // The cap: whole credits, above what is used.
    const change = page.getByRole("button", { name: "Change: Credit cap" });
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
    await shot(page, "cap-dialog", "The new cap must be above the credits already used.", { fullPage: false });
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await page.getByText("142 of 800 used").waitFor();
    t.assert.equal(await change.evaluate((element) => element === document.activeElement), true, "focus returns to Change");

    // Pause and resume, then stop after one question.
    await page.goto(`${web.url}/goals/${invoices}`);
    await state(page, "In progress").waitFor();
    await shot(page, "detail-in-progress", "Done when and progress, plan, history, next check and credits.");
    await page.getByRole("button", { name: "Pause" }).click();
    await page.getByRole("button", { name: "Resume" }).waitFor();
    t.assert.equal(await state(page, "Paused").count(), 2, "the badge and the next check");
    t.assert.deepEqual(await t.query('SELECT status,"nextRunAt" FROM reminder WHERE id=$1', [invoices]), [{ status: "paused", nextRunAt: null }]);
    await page.getByRole("button", { name: "Resume" }).click();
    await state(page, "In progress").waitFor();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await state(page, "In progress").waitFor();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("alertdialog").getByText("You can’t resume it later.").waitFor();
    await page.getByRole("button", { name: "Stop goal" }).click();
    await state(page, "Stopped").waitFor();
    for (const name of ["Pause", "Resume", "Stop", "Change: Credit cap"]) t.assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0);

    // At its cap a goal resumes with a higher cap.
    await page.goto(`${web.url}/goals/${capped}`);
    await page.getByRole("button", { name: "Resume" }).click();
    await cap.fill("400");
    await dialog.getByRole("button", { name: "Save" }).click();
    await state(page, "In progress").waitFor();
    await page.getByText("200 of 400 used").waitFor();

    await page.goto(`${web.url}/goals/${help}`);
    await page.getByRole("heading", { name: "Help center is live" }).waitFor();
    t.assert.equal(await page.getByText("48 articles").evaluate((element) => element.tagName), "STRONG");
    t.assert.equal(await page.getByText("## Help center").count(), 0, "the history does not repeat the result");
    t.assert.equal(await page.getByRole("button", { name: /Pause|Stop|Change/ }).count(), 0);
    await shot(page, "detail-done", "A finished goal starts with its result.");

    // With billing off the API leaves credits out, and so does the page.
    await page.route("**/goals/" + interviews, async (route) => {
      if (route.request().resourceType() !== "fetch" || !route.request().url().includes("/api/")) return route.continue();
      const response = await route.fetch(), body = await response.json();
      delete body.goal.credits;
      await route.fulfill({ response, json: body });
    });
    await page.goto(`${web.url}/goals/${interviews}`);
    await panel.waitFor();
    t.assert.equal(await page.getByText("Credit cap").count(), 0);

    // A teammate sees none of these goals.
    const empty = await t.page(bob);
    await empty.goto(`${web.url}/goals/${interviews}`);
    await empty.getByText("Goal not found").waitFor({ timeout: 60_000 });
    await empty.getByRole("link", { name: "Back to Goals" }).click();
    await empty.getByText("Give Waka a goal in Slack").waitFor();
    t.assert.equal(await empty.getByText("Book ten customer interviews by").count(), 1);
    await shot(empty, "empty", "What a goal is, and a message to copy into Slack.");
    await empty.getByRole("button", { name: "Copy" }).click();
    await empty.getByText("Copied", { exact: true }).waitFor();

    // Phones, and the longest language.
    await t.query("UPDATE reminder SET status='active',\"nextRunAt\"=$2 WHERE id=$1", [invoices, hours(44)]);
    const phone = await t.page(ada, { viewport: PHONE });
    for (const [path, text, name] of [["", "Waiting for you", "list-390"], ["/" + invoices, "In progress", "detail-in-progress-390"],
      ["/" + interviews, "Waiting for you", "detail-waiting-390"], ["/" + help, "Help center is live", "detail-done-390"]]) {
      await phone.goto(web.url + "/goals" + path);
      await phone.getByRole("main").getByText(text).first().waitFor();
      await shot(phone, name, "The same page on a phone.");
    }
    await phone.goto(`${web.url}/goals/${interviews}`);
    await phone.getByRole("button", { name: "Change: Credit cap" }).click();
    await phone.getByRole("dialog").waitFor();
    await shot(phone, "cap-dialog-390", "The cap on a phone.", { fullPage: false });
    const emptyPhone = await t.page(bob, { viewport: PHONE });
    await emptyPhone.goto(web.url + "/goals");
    await emptyPhone.getByText("Give Waka a goal in Slack").waitFor();
    await shot(emptyPhone, "empty-390", "The empty page on a phone.");
    const pages = [page, empty, phone, emptyPhone];
    for (const [locale, waiting] of [["zh", "等你决定"], ["pt-BR", "Aguardando você"], ["de", "Wartet auf Sie"]]) {
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const local = await t.page(ada, { locale, viewport: PHONE });
      pages.push(local);
      for (const path of ["", "/" + interviews]) {
        await local.goto(web.url + "/goals" + path);
        await local.getByRole("main").getByText(waiting).first().waitFor();
        await shot(local, `${path ? "detail" : "list"}-${locale}-390`, "The same page in another language.");
      }
    }
    for (const each of pages) t.assert.deepEqual(each.errors.filter((error) => !error.includes("404")), []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 200_000, billing: true });
