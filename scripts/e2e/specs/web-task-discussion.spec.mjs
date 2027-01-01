import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { seedObject, test, waitFor } from "../harness.mjs";

test("private task discussion uses the creator's thread, edits in place and asks before rescheduling", async t => {
  const admin = await t.user("Admin"), team = await t.team(admin, "Daily reports");
  const owner = await t.member(admin, team, "Editor"), peer = await t.member(admin, team, "Reader");
  const outsider = await t.user("Guest");
  await t.team(outsider, "Other team");
  const [{ id: member }] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, owner.userId]);
  await t.query(`UPDATE "user" SET locale='zh', "timeZone"='UTC' WHERE id=$1`, [owner.userId]);
  const delivery = randomUUID();
  await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,'web',$3,'p2p',$4)`,
    [delivery, team.id, "web:" + member + ":chat", member]);
  async function seed(title, once = false, paused = false) {
    const id = randomUUID();
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"localStart","minuteOfDay",
      weekdays,"timeZone",status,"nextRunAt",visibility,"contextMode","updatedAt",board)
      VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,'UTC',$10,$11,'org','task',now(),$12)`,
      [id, team.id, owner.userId, delivery, title, once ? "once" : "weekly", once ? "2025-01-01 11:00:00" : null,
        once ? null : 540, once ? [] : [1,2,3,4,5,6,7], once ? "completed" : paused ? "paused" : "active",
        once || paused ? null : new Date(Date.now() + 86400000), paused ? { plan: [], log: [], taskPausedFor: "delivery_failed" } : null]);
    return id;
  }
  const scheduled = await seed("晨间简报"), past = await seed("提交合同", true), waiting = await seed("库存检查", false, true);
  const external = [];
  for (const platform of ["slack", "teams"]) {
    const chatId = randomUUID();
    await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,'group',$5)`,
      [chatId, team.id, platform, platform === "slack" ? "CEXAMPLE:123.456" : "unavailable", member]);
    const id = await seed(platform + " 更新", false, true);
    await t.query('UPDATE reminder SET "chatId"=$1 WHERE id=$2', [chatId, id]);
    external.push(id);
  }
  const address = "discuss-" + scheduled, full = "web:" + member + ":" + address;
  const task = async id => (await t.query('SELECT * FROM reminder WHERE id=$1', [id]))[0];
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
  const log = join(env.WAKA_LOCAL_BLOB_DIR, "..", "discussion.log");
  const web = await t.stack.startWeb("task-discussion", {
    ...env, NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url)),
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: log, WAKA_MODEL: "local/discussion", WAKA_MODEL_CONTEXT_TOKENS: "200000",
    AI_GATEWAY_API_KEY: "local-only", WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_BILLING: "",
  }, { cleanEnv: true });
  const request = (actor, path, data) => fetch(web.url + path, {
    headers: { cookie: actor.cookie, origin: web.url, "content-type": "application/json" },
    ...(data && { method: "POST", body: JSON.stringify(data) }),
  });
  const history = (actor, id) => request(actor, "/eve/v1/web?conversation=" + encodeURIComponent(id));
  const post = (actor, id) => request(actor, "/eve/v1/web", { id,
    messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text: "private" }] }] });
  const prefix = "/api/orgs/" + team.id, bytes = "private contents", hash = createHash("sha256").update(bytes).digest("hex");
  const upload = prefix + "/uploads/" + hash.slice(0,24) + "/notes.txt", file = prefix + "/files/" + hash + "/notes.txt";
  const root = team.id + "/member/" + owner.userId + "/workspace/";
  await seedObject(t, root + "inbox/" + hash.slice(0,24) + "/notes.txt", bytes, "text/plain");
  await seedObject(t, root + "outputs/shared/" + hash + "/notes.txt", bytes, "text/plain");
  const denied = async (who, status = 404) => {
    for (const id of [address, full, "discuss-" + past, "discuss-" + randomUUID()]) {
      t.assert.equal((await history(who, id)).status, status);
      t.assert.equal((await post(who, id)).status, status);
      const stop = await fetch(web.url + "/eve/v1/web?conversation=" + encodeURIComponent(id), {
        method: "DELETE", headers: { cookie: who.cookie, origin: web.url },
      });
      t.assert.equal(stop.status, status);
    }
    for (const path of [upload, file, upload + "?chat=" + delivery, file + "?chat=" + delivery, file + "?chat=" + full, upload + "?chat=" + full]) {
      t.assert.ok([401,403,404].includes((await request(who, path)).status));
    }
  };
  try {
    for (const url of [file, upload]) t.assert.equal(await (await request(owner, url)).text(), bytes);
    for (const actor of [peer, admin, outsider]) await denied(actor);
    t.assert.equal((await history(owner, "discuss-" + randomUUID())).status, 404);
    const modelLog = () => readFile(log, "utf8").catch(() => "");
    const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0,10) + "T15:00";
    for (const width of [1440,1024,390]) {
      const page = await t.page(owner, { viewport: { width, height: width === 390 ? 844 : 900 }, touch: width === 390, locale: "zh-CN", timezoneId: "UTC" });
      page.setDefaultTimeout(16000);
      const press = locator => width === 390 ? locator.tap() : locator.click();
      const proof = async (name, caption) => {
        await t.screenshot(page, width + "-" + name, { caption, fullPage: false });
        if (process.env.WAKA_PROOF_DIR) await page.screenshot({ path: join(process.env.WAKA_PROOF_DIR, width + "-" + name + ".png") });
      };
      const row = id => page.locator('[data-goal-row-key$=":' + id + '"]');
      const li = id => row(id).locator("xpath=ancestor::li[1]");
      const panel = page.locator('[data-slot="goals-side-chat"]'), modal = page.locator('[data-slot="dialog-content"][data-open]');
      const input = panel.locator('textarea[name="message"]');
      const focus = async loc => waitFor(() => loc.evaluate(el => el === document.activeElement), { message: "focus restored" });
      const close = async () => {
        await press(panel.getByRole("button", { name: width === 1440 ? "关闭聊天" : "返回", exact: true }));
        await panel.waitFor({ state: "detached" });
      };
      const menu = async (item, name) => {
        if (width !== 390) await item.hover();
        await press(item.getByRole("button", { name: "更多操作" }));
        await press(page.getByRole("menuitem", { name, exact: true }));
      };
      const send = async (text, approve = false, target = text.includes("每天") ? scheduled : past) => {
        const read = async () => (await (await history(owner, new URL(page.url()).searchParams.get("chat"))).json()).messages;
        const offset = (await read()).length;
        const version = approve ? (await task(target)).scheduleVersion : 0;
        const moved = async () => (await task(target)).scheduleVersion > version;
        await input.fill("#e2e discuss " + text);
        await input.press("Enter");
        if (approve) {
          const button = panel.getByRole("button", { name: /^(批准|允许|Approve|同意)$/ });
          await waitFor(async () => await button.count() || await moved(),
            { timeout: 60000, message: "task updated or awaiting approval" });
          if (await button.count()) await press(button.last());
          // The approval card is already an assistant message, so wait for the approved edit itself.
          await waitFor(moved, { timeout: 60000, message: "approved edit saved" });
        }
        await panel.locator(".is-assistant").last().waitFor({ timeout: 60000 });
        await waitFor(async () => {
          const messages = (await read()).slice(offset);
          return messages.at(-1)?.role === "assistant" && messages.some(m => JSON.stringify(m).includes(text));
        }, { timeout: 60000, message: "reply saved" });
      };
      const checkSending = async () => {
        const id = await seed("领取材料", true), turn = randomUUID();
        await t.query("UPDATE reminder SET status='active' WHERE id=$1", [id]);
        await page.goto(web.url + "/goals");
        const checkbox = li(id).getByRole("checkbox");
        await checkbox.waitFor();
        t.assert.equal(await checkbox.isEnabled(), true);
        await t.query("UPDATE reminder SET status='completed' WHERE id=$1", [id]);
        await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId") VALUES
          ($1,$2,$3,'user','[]',NULL,$1), ($4,$2,$3,'assistant','[]','unknown',$1)`, [turn, team.id, delivery, randomUUID()]);
        await t.query(`INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","executedAt",status,trigger,"messageId")
          VALUES ($1,$2,now(),now(),'executed','schedule',$3)`, [randomUUID(), id, turn]);
        const warning = "正在发送，请稍后操作";
        const conflict = page.waitForResponse(res => res.url().endsWith("/reminders/" + id + "?markComplete=1") && res.status() === 409);
        await press(checkbox);
        t.assert.equal((await (await conflict).json()).error, "reminder_sending");
        const toast = page.locator("[data-sonner-toast]").filter({ hasText: warning }).first();
        await toast.waitFor();
        await waitFor(() => checkbox.isDisabled(), { message: "stale checkbox refreshes after a conflict" });
        t.assert.equal(await checkbox.evaluate(el => document.getElementById(el.getAttribute("aria-describedby"))?.textContent), warning);
        await toast.waitFor({ state: "hidden" });
        const unchanged = await task(id);
        if (width === 390) await checkbox.tap({ force: true });
        else await checkbox.press("Space");
        await toast.waitFor();
        await proof("sending-after", "A keyboard or touch action explains why a sending reminder cannot be checked off.");
        for (const target of [li(id), modal]) {
          if (target === modal) await press(row(id));
          if (width !== 390) await target.hover();
          await press(target.getByRole("button", { name: "更多操作" }));
          const mark = page.getByRole("menuitem", { name: /标为完成/ });
          await mark.getByText(warning).waitFor();
          t.assert.equal(await mark.isDisabled(), true);
          await page.keyboard.press("Escape");
          await mark.waitFor({ state: "hidden" });
        }
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "detached" });
        t.assert.deepEqual(await task(id), unchanged);
        await t.query(`UPDATE message SET status='done',"finishedAt"=now(),parts=$2 WHERE "turnId"=$1 AND role='assistant'`,
          [turn, JSON.stringify([{ type: "tool-post_message", toolCallId: "sent", state: "output-available", input: { message: "Sent" }, output: { ok: true } }])]);
        await press(page.getByRole("button", { name: width === 390 ? /^已完成 2$/ : /^已完成 1$/ }));
        t.assert.equal(await checkbox.getAttribute("aria-checked"), "true");
        await press(checkbox);
        await panel.getByText("要再提醒一次吗？告诉我时间就行。").waitFor();
        await proof("sending-ask", "After delivery, moving the reminder back asks for a new time.");
        t.assert.equal((await task(id)).status, "completed");
        await send(future, true, id);
        const restored = await task(id);
        t.assert.equal(restored.status, "active");
        t.assert.equal(restored.scheduleVersion, 1);
        await close();
        await row(id).waitFor();
        await proof("sending-restored", "The same reminder returns to the list with its new time.");
        await t.api(owner, prefix + "/reminders/" + id, { method: "DELETE" });
        t.assert.equal((await task(id)).status, "cancelled");
      };
      const details = [];
      page.on("request", req => {
        const path = new URL(req.url()).pathname;
        if (/\/reminders\/[^/]+$/.test(path)) details.push(path);
      });
      await page.goto(web.url + "/goals");
      await row(scheduled).waitFor({ timeout: 90000 });
      const layout = () => page.locator("[data-goal-row-key]").evaluateAll(rows => rows.map(row => {
        const { x, y } = row.getBoundingClientRect();
        return [row.dataset.goalRowKey, x, y];
      }));
      for (const id of external) await row(id).waitFor();
      const before = await layout();
      if (width !== 390) await li(scheduled).hover();
      await press(li(scheduled).getByRole("button", { name: "更多操作" }));
      const discuss = page.getByRole("menuitem", { name: "讨论", exact: true });
      await discuss.waitFor();
      t.assert.deepEqual(details, [], "the list reads no task details, including waiting Slack and Teams tasks");
      await press(discuss);
      await focus(input);
      await panel.getByText("只有你能看到").waitFor();
      t.assert.equal((await panel.boundingBox()).width, width === 1440 ? 576 : width);
      if (width === 1440) {
        await panel.getByText("还没有聊过这个目标").waitFor();
        t.assert.deepEqual(await layout(), before);
        await proof("empty", "The creator opens a private task discussion without moving the list.");
      } else await panel.getByText(/改到每天/).waitFor();
      if (width === 1440) await close();
      else {
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
      }
      await focus(row(scheduled));
      if (width === 1440) {
        await press(li(external[0]).getByText("结果一直送不到，已停下"));
        await modal.getByRole("heading", { name: "slack 更新", exact: true }).waitFor();
        t.assert.equal(await panel.count(), 0);
        t.assert.ok(details.includes(prefix + "/reminders/" + external[0]));
        t.assert.ok(!details.includes(prefix + "/reminders/" + external[1]));
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "detached" });
      }
      await press(row(scheduled));
      await press(modal.getByRole("button", { name: "讨论", exact: true }));
      await focus(input);
      await proof("discussion", "Discuss keeps task details open and focuses the composer.");
      if (width === 1440) {
        await panel.locator("input[type=file]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(bytes) });
        await panel.locator("form li[data-status=ready]").waitFor();
        await send("改到每天 10 点，标题改成每日简报", true);
        await modal.getByText("每日简报", { exact: true }).waitFor();
        await row(scheduled).getByText("每日简报", { exact: true }).waitFor();
        const saved = await task(scheduled);
        t.assert.equal(saved.minuteOfDay, 600);
        t.assert.equal(saved.chatId, delivery);
        await page.reload();
        await panel.getByText(/改到每天/).waitFor();
      }
      await proof("updated", "The new title and daily schedule survive a reload.");
      if (width === 1440) {
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "detached" });
        await focus(row(scheduled));
        await close();
      } else {
        await close();
        await focus(modal.getByRole("button", { name: "讨论", exact: true }));
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "detached" });
      }
      await row(scheduled).getByText("每日简报", { exact: true }).waitFor();
      await proof("list", "The list shows the updated task at 10:00.");
      await press(li(waiting).getByText("结果一直送不到，已停下"));
      await focus(input);
      await panel.getByText("还没有聊过这个目标").waitFor();
      if (width === 390) await proof("empty", "Another task has a separate empty history.");
      await close();
      if (width === 1024) continue;
      if (width === 390) {
        await press(row(past));
        await press(modal.getByRole("button", { name: "讨论", exact: true }));
        await panel.getByText(/T15:00/).first().waitFor();
        t.assert.equal(await panel.getByText("要再提醒一次吗？告诉我时间就行。").count(), 1);
        await proof("restored", "The same reminder is active on a second device.");
        await close();
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "detached" });
        await checkSending();
        continue;
      }
      await press(page.getByRole("button", { name: /^已完成 1$/ }));
      const question = panel.getByText("要再提醒一次吗？告诉我时间就行。");
      for (const entry of ["modal", "menu", "checkbox"]) {
        const calls = await modelLog();
        if (entry === "modal") {
          await press(row(past));
          await menu(modal, "放回进行中");
        } else if (entry === "menu") await menu(li(past), "放回进行中");
        else await press(li(past).getByRole("checkbox"));
        await question.waitFor();
        t.assert.equal(await modelLog(), calls);
        t.assert.equal((await task(past)).status, "completed");
        if (entry === "checkbox") break;
        await close();
        if (entry === "modal") {
          await page.keyboard.press("Escape");
          await modal.waitFor({ state: "detached" });
        }
      }
      await proof("ask", "A past reminder stays completed until the creator supplies a future time.");
      await page.setViewportSize({ width: 390, height: 844 });
      await panel.locator('[aria-label="返回"]').waitFor();
      if (process.env.WAKA_PROOF_DIR) await page.screenshot({ path: join(process.env.WAKA_PROOF_DIR, "390-ask.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
      const stored = async () => (await (await history(owner, "discuss-" + past)).json()).messages;
      t.assert.deepEqual(await stored(), []);
      await send("好的");
      const exchange = await stored();
      t.assert.deepEqual(exchange.slice(0, 2).map(m => m.role), ["assistant", "user"]);
      t.assert.equal(exchange[0].parts[0].text, "要再提醒一次吗？告诉我时间就行。");
      t.assert.match(exchange[1].parts[0].text, /好的/);
      await panel.getByText("请告诉我新的提醒时间。").waitFor();
      t.assert.equal(await question.count(), 1);
      await page.reload();
      await panel.getByText("请告诉我新的提醒时间。").waitFor();
      await question.waitFor();
      t.assert.equal(await question.count(), 1);
      await proof("answered", "The question stays above the reply after reload. The reminder is still completed.");
      t.assert.equal((await task(past)).status, "completed");
      await page.setViewportSize({ width: 390, height: 844 });
      if (process.env.WAKA_PROOF_DIR) await page.screenshot({ path: join(process.env.WAKA_PROOF_DIR, "390-answered.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
      await send("2025-01-01T12:00");
      t.assert.equal((await task(past)).status, "completed");
      await send(future, true);
      await waitFor(async () => (await task(past)).status === "active");
      await page.locator("#unified-goals-active-heading").locator("..").getByText("提交合同", { exact: true }).first().waitFor();
      await proof("restored", "One existing reminder returns to the active list.");
      const updated = (await task(past)).updatedAt;
      await send(future);
      t.assert.deepEqual((await task(past)).updatedAt, updated);
      t.assert.equal((await task(past)).scheduleVersion, 1);
      t.assert.equal((await task(past)).chatId, delivery);
      await close();

      // The fake decision model returns a positive verdict only for the question followed by the direct answer.
      const personal = await seed("取包裹", true);
      await t.query("UPDATE reminder SET visibility='personal' WHERE id=$1", [personal]);
      await page.reload();
      await press(page.getByRole("button", { name: /^已完成 1$/ }));
      await press(li(personal).getByRole("checkbox"));
      await question.waitFor();
      await send(future);
      t.assert.equal((await modelLog()).split('"directAnswer":true').length - 1, 1);
      t.assert.equal((await task(personal)).status, "active");
      t.assert.equal((await task(personal)).scheduleVersion, 1);
      await proof("direct", "A direct reply with a future time passes the ordinary personal reminder check.");
      await close();
      await checkSending();
    }
    const messages = async id => JSON.stringify((await (await history(owner, id)).json()).messages);
    t.assert.match(await messages(full), /改到每天/);
    t.assert.match(await messages(full), /notes[.]txt/);
    for (const actor of [peer, admin, outsider]) await denied(actor);
    t.assert.doesNotMatch(await messages(full), /T15:00/);
    t.assert.doesNotMatch(await messages("chat"), /改到每天|T15:00/);
    t.assert.equal((await t.query('SELECT id FROM chat WHERE "channelId"=$1', [full])).length, 1);
    await t.api(owner, prefix + "/reminders/" + scheduled, { method: "DELETE" });
    t.assert.deepEqual(await t.query('SELECT id FROM chat WHERE "channelId"=$1', [full]), []);
    t.assert.equal((await history(owner, full)).status, 404);
    t.assert.deepEqual(await t.query("SELECT 1 FROM chat_state_cache WHERE key_prefix='web' AND cache_key LIKE $1", ["uploads:%:" + full]), []);
    t.assert.match(await messages("discuss-" + past), /T15:00/);
    await t.api(admin, "/api/auth/organization/remove-member", { method: "POST", body: { memberIdOrEmail: member, organizationId: team.id } });
    await denied(owner, 401);
    t.assert.deepEqual(await t.query("SELECT 1 FROM chat_state_lists WHERE list_key LIKE $1", ["msg-history:web:" + member + ":discuss-%"]), []);
  } finally {
    await web.stop();
  }
}, { timeout: 480000 });
