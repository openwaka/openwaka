// New goal creation inside the right-side chat behind WAKA_FLAG_UNIFIED_GOALS:
// 1. Click "New goal" -> stays on /goals?chat=new with right-side chat open, composer focused, zero left-column shift (C2)
// 2. Click "Start" -> new goal appears at row #1 and highlights ~2.4s (L8); right side chat transitions to ?chat={id}
//    WITHOUT remounting ChatView or interrupting an in-flight streaming reply; user can continue chatting immediately;
//    browser Back does not return to a state that recreates a goal
// 3. Double-clicking "Start" sends one approval and creates exactly 1 goal in PostgreSQL (P11, E12)
// 4. One-time reminder prompt ("明天下午 3 点提醒我...") replies with confirmation, no plan card, no new goal row (P10, E13)
// 5. Closing before Start resumes the unfinished draft; switching to another goal preserves the draft; Start over + Undo works
// 6. Legacy /goals/new and /goals/new?talk=... redirect to /goals?chat=new[&talk=...] preserving other params & hash
//    Leaving a linked draft, Start over + Undo there, and a failed goal list keep the address and the open draft in step
// 7. Full-screen behavior on 1024px & 390px (Esc, Back, focus, inert isolation, draft resume, legacy link, Start)
// 8. Teams without webGoals (WAKA_FLAG_WEB_GOALS=0) hide the entry and redirect /goals/new and /goals?chat=new back to /goals
import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { test } from "../harness.mjs";

const DESKTOP = { width: 1440, height: 900 };
const MEDIUM_1024 = { width: 1024, height: 768 };
const MOBILE = { width: 390, height: 844 };
const CREDIT = 2_500;
const PROOF_DIR = process.env.WAKA_BLOCK2B_PROOF_DIR || "";

const hoursFromNow = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

const sse = (...parts) =>
  [...parts.map((part) => JSON.stringify(part)), "[DONE]"].map((part) => `data: ${part}\n\n`).join("");

const buttons = (id, labels) =>
  `\n\n${labels.map((label, i) => `${i + 1}. ${label}`).join("\n")}\n\n<!--waka-answers:${encodeURIComponent(JSON.stringify([id, ...labels.map((_, i) => "o" + i)]))}-->`;

const approval = (id, lines) => lines.join("  \n") + buttons(id, ["Approve", "Deny"]);

const planCard = (
  id,
  {
    title,
    cap = 3000,
    doneWhen,
    steps,
    accounts = [],
    words = ["开始这个目标？", "积分上限", "完成条件", "计划"],
    notice = ["自动检查可以使用你自己的账号和团队账号。"],
  },
) =>
  `<!--waka-goal:session.${id}-->  \n` +
  approval(id, [
    words[0],
    title,
    `${words[1]} · ${cap}`,
    `${words[2]} · ${doneWhen}`,
    words[3],
    ...steps.map((step, i) => `${i + 1}. ${step}`),
    ...notice,
    ...accounts,
  ]);

async function saveProof(t, page, filename, caption) {
  await page.waitForTimeout(180);
  await t.screenshot(page, filename.replace(/\.png$/, ""), { caption, fullPage: false });
  if (PROOF_DIR) {
    await mkdir(PROOF_DIR, { recursive: true });
    await page.screenshot({ path: join(PROOF_DIR, filename), fullPage: false });
  }
}

async function assertNoOverflow(t, page, label) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  t.assert.ok(fits, `${label}: horizontal overflow detected`);
}

function createMockTalks() {
  const all = new Map();
  const deleted = [];
  const of = (raw) => {
    const key = String(raw || "chat").split(":").at(-1);
    return all.get(key) ?? all.set(key, { messages: [] }).get(key);
  };

  async function mount(page, answer) {
    await page.route("**/eve/v1/web**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === "DELETE") {
        const key = String(url.searchParams.get("conversation") || "").split(":").at(-1);
        deleted.push(key);
        all.delete(key);
        return route.fulfill({ status: 200, json: { ok: true } });
      }
      const posted = req.method() === "POST" ? req.postDataJSON() : null;
      const convKey = String(posted?.id ?? url.searchParams.get("conversation") ?? "chat").split(":").at(-1);
      const talk = of(convKey);

      if (!posted) {
        return route.fulfill({
          json: {
            messages: talk.messages,
            ...(talk.goalId ? { goalId: talk.goalId } : {}),
          },
        });
      }

      const userMsg = posted.messages.at(-1);
      const said = userMsg.parts.filter((p) => p.type === "text").map((p) => p.text).join("");
      talk.messages.push({ ...userMsg, metadata: { at: new Date().toISOString() } });
      const result = await answer({ said, metadata: userMsg.metadata, convKey, talk });
      const replyId = `reply:${encodeURIComponent(userMsg.id)}:${talk.messages.length}`;
      const replyText = typeof result === "string" ? result : (result?.text ?? "");
      if (replyText) {
        talk.messages.push({
          id: replyId,
          role: "assistant",
          parts: [{ type: "text", text: replyText }],
          metadata: { at: new Date().toISOString() },
        });
      }
      const chunks = typeof result === "object" && result?.chunks ? result.chunks : replyText ? [replyText] : [];
      await route.fulfill({
        headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
        body: sse(
          { type: "start", messageId: replyId },
          ...(chunks.length
            ? [
                { type: "text-start", id: "t" },
                ...chunks.map((delta) => ({ type: "text-delta", id: "t", delta })),
                { type: "text-end", id: "t" },
              ]
            : []),
          { type: "finish" },
        ),
      });
    });
  }

  return { all, deleted, of, mount };
}

test("unified goals new-in-side-chat: zero-remount start, double-click guard, reminder boundary, drafts, legacy links, breakpoints, and video", async (t) => {
  const ada = await t.user("陈明");
  const team = await t.team(ada, "北极星团队");
  await t.query(
    `INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
     VALUES ($1, $2, 'starter', 10000000, 10000000)`,
    [randomUUID(), team.id],
  );
  await t.query(`UPDATE "user" SET locale = 'zh', "timeZone" = 'Asia/Shanghai', "emailVerified" = true WHERE id = $1`, [ada.userId]);
  const memberId = (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, ada.userId]))[0].id;

  let seq = 0;
  async function seedGoal({ title, conv, board, status = "active", cap = 500, createdHoursAgo = 12 }) {
    const chatId = randomUUID();
    const id = randomUUID();
    const conversation = conv ?? `goal-${randomUUID().replaceAll("-", "")}`;
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [chatId, team.id, "web", `web:${memberId}:${conversation}`, "p2p", memberId],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
        kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'personal','once',date_trunc('minute',now()),'conversation','Asia/Shanghai',now()-$11*interval '1 hour',now()-$12*interval '1 minute')`,
      [
        id,
        team.id,
        ada.userId,
        chatId,
        title,
        board.doneWhen ?? title,
        cap * CREDIT,
        JSON.stringify({ log: [], ...board }),
        status,
        hoursFromNow(8),
        createdHoursAgo,
        ++seq,
      ],
    );
    return { id, conv: conversation };
  }

  // Existing waiting goal (tests that newly started goal still appears at row #1 above waiting items per L8!)
  const existingWaiting = await seedGoal({
    title: "跟进 4 封没回的报价",
    createdHoursAgo: 36,
    board: {
      doneWhen: "4 家客户明确答复",
      plan: [{ step: "发首轮跟进", done: true }],
      progress: "2 / 4 家已答复",
      waitingFor: "先联系哪家客户",
      waitingSince: hoursFromNow(-3),
    },
  });

  const talks = createMockTalks();

  // Also capture the "before" legacy full-page /goals/new screenshot when unified-goals is OFF
  if (PROOF_DIR) {
    const webOff = await t.stack.startWeb("unified-goals-new-before", {
      WAKA_FLAG_UNIFIED_GOALS: "0",
      WAKA_FLAG_WEB_GOALS: "1",
      WAKA_BILLING: "1",
    });
    try {
      const beforePage = await t.page(ada, { viewport: DESKTOP, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
      await talks.mount(beforePage, async () => "");
      await beforePage.goto(`${webOff.url}/goals/new`);
      await beforePage.getByRole("heading", { name: "想要什么结果？" }).waitFor({ timeout: 60_000 });
      await saveProof(t, beforePage, "00-before-fullpage-1440.png", "改前：点新建目标会离开列表跳到 /goals/new 整页");
      await beforePage.close();
    } finally {
      await webOff.stop();
    }
  }

  const web = await t.stack.startWeb("unified-goals-new-side-chat", {
    WAKA_FLAG_UNIFIED_GOALS: "1",
    WAKA_FLAG_ACTIVITY: "1",
    WAKA_FLAG_WEB_GOALS: "1",
    WAKA_BILLING: "1",
  });

  let releaseStartStream = null;
  try {
    talks.of(existingWaiting.conv).messages.push(
      { id: "ew-u1", role: "user", parts: [{ type: "text", text: "帮我跟进 4 封报价" }], metadata: { at: hoursFromNow(-35) } },
      { id: "ew-a1", role: "assistant", parts: [{ type: "text", text: "先联系哪家客户？" }], metadata: { at: hoursFromNow(-3) } },
    );
    // Pre-seeded linked draft (simulating a draft opened from Activity or another device via /goals/new?talk=...)
    const linkedDraftConv = `goal-${randomUUID().replaceAll("-", "")}`;
    talks.of(linkedDraftConv).messages.push(
      { id: "ld-u1", role: "user", parts: [{ type: "text", text: "帮我整理本月客户回访" }], metadata: { at: hoursFromNow(-2) } },
      { id: "ld-a1", role: "assistant", parts: [{ type: "text", text: "好的，请问要覆盖哪些地区的客户？" }], metadata: { at: hoursFromNow(-2) } },
    );

    let startPlanApprovals = 0;
    let doubleClickApprovals = 0;
    let doubleClickGoalId = null;
    let createdInterviewGoalId = null;

    const answer = async ({ said, metadata, convKey, talk }) => {
      if (said.includes("约 10 场客户访谈")) {
        return planCard("plan-interviews", {
          title: "约 10 场客户访谈",
          cap: 3000,
          doneWhen: "10 位客户回信确认时间并写入日历",
          steps: ["筛选 30 位近期活跃客户", "分批发出访谈邀请", "确认时间并写入日历"],
        });
      }
      if (said.includes("plan-interviews") || said.includes("plan-double") || said.includes("plan-narrow") || said.startsWith("[waka:answer:")) {
        if (talk.pendingKind === "double-click") {
          doubleClickApprovals += 1;
          const created = await seedGoal({
            title: "双击防重测试目标",
            conv: convKey,
            cap: Number(metadata?.goalCap) || 2000,
            createdHoursAgo: 0,
            board: {
              doneWhen: "只建一次目标",
              plan: [{ step: "确认不重复创建", done: false }],
              progress: "已开始",
            },
          });
          doubleClickGoalId = created.id;
          talk.goalId = created.id;
          return "已开始「双击防重测试目标」。";
        }
        if (said.includes("plan-narrow")) {
          const created = await seedGoal({
            title: "窄屏新建目标",
            conv: convKey,
            cap: Number(metadata?.goalCap) || 2500,
            createdHoursAgo: 0,
            board: {
              doneWhen: "完成窄屏新建闭环",
              plan: [
                { step: "发送首轮同步", done: false },
                { step: "收集回复", done: false },
              ],
              progress: "正在发送首轮同步",
            },
          });
          talk.goalId = created.id;
          return "已开始！我会先发送首轮同步，收到回复后第一时间告诉你。";
        }
        startPlanApprovals += 1;
        const created = await seedGoal({
          title: "约 10 场客户访谈",
          conv: convKey,
          cap: Number(metadata?.goalCap) || 3000,
          createdHoursAgo: 0,
          board: {
            doneWhen: "10 位客户回信确认时间并写入日历",
            plan: [
              { step: "筛选 30 位近期活跃客户", done: false },
              { step: "分批发出访谈邀请", done: false },
              { step: "确认时间并写入日历", done: false },
            ],
            progress: "正在筛选首批客户名单",
          },
        });
        createdInterviewGoalId = created.id;
        talk.goalId = created.id;
        // Hold stream completion until the client poll notices `goalId` and switches URL to `?chat={id}`,
        // proving zero remount and uninterrupted streaming delivery!
        if (talk.holdStream) {
          await new Promise((resolve) => {
            releaseStartStream = resolve;
          });
        }
        return {
          text: "已开始！我会先从最近 30 天活跃客户里筛出首批名单，约好第一场后第一时间告诉你。",
          chunks: ["已开始！我会先从最近 30 天活跃客户里筛出首批名单，", "约好第一场后第一时间告诉你。"],
        };
      }
      if (said.includes("测试双击开始")) {
        talk.pendingKind = "double-click";
        return planCard("plan-double", {
          title: "双击防重测试目标",
          cap: 2000,
          doneWhen: "只建一次目标",
          steps: ["确认不重复创建"],
        });
      }
      if (said.includes("明天下午 3 点提醒我")) {
        // Seed a one-time reminder (kind='once', no capMicros -> NOT a goal)
        const tomorrowAtThree = `${new Date(Date.now() + 32 * 3_600_000).toISOString().slice(0, 10)} 15:00`; // Shanghai is UTC+8.
        const rChat = randomUUID();
        const rId = randomUUID();
        await t.query(
          'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
          [rChat, team.id, "web", `web:${memberId}:once-${rId}`, "p2p", memberId],
        );
        await t.query(
          `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,status,"nextRunAt",visibility,
            kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
           VALUES ($1,$2,$3,$4,'给客户发合同','明天下午 3 点提醒我给客户发合同','active',$5::timestamp AT TIME ZONE 'Asia/Shanghai' AT TIME ZONE 'UTC','personal','once',$5,'task','Asia/Shanghai',now(),now())`,
          [rId, team.id, ada.userId, rChat, tomorrowAtThree],
        );
        return "好的，已经定好明天 15:00 提醒你给客户发合同。";
      }
      if (said.includes("窄屏新建目标")) {
        return planCard("plan-narrow", {
          title: "窄屏新建目标",
          cap: 2500,
          doneWhen: "完成窄屏新建闭环",
          steps: ["发送首轮同步", "收集回复"],
        });
      }
      if (said.includes("继续补充一句")) {
        return "收到，我会优先联系华东区客户。";
      }
      return `已记下：${said}`;
    };

    const page = await t.page(ada, { viewport: DESKTOP, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
    await talks.mount(page, answer);

    // ---- 1. Click "新建目标" on desktop 1440: stays on /goals?chat=new, composer focused, C2 zero left shift ----
    await page.goto(`${web.url}/goals`);
    const waitingRow = page.locator(`[data-goal-row-key="goal:${existingWaiting.id}"]`);
    await waitingRow.waitFor({ timeout: 60_000 });
    const beforeRect = await page.evaluate((id) => {
      const h1 = document.querySelector("h1")?.getBoundingClientRect();
      const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`)?.getBoundingClientRect();
      return { h1Left: Math.round(h1.left), h1Top: Math.round(h1.top), rowLeft: Math.round(row.left), rowTop: Math.round(row.top) };
    }, existingWaiting.id);

    const newGoalBtn = page.getByRole("button", { name: "新建目标" });
    await newGoalBtn.click();
    await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("chat") === "new", { timeout: 15_000 });
    const sideChat = page.locator('[data-slot="goals-side-chat"]');
    await sideChat.waitFor({ timeout: 15_000 });
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "message", { timeout: 10_000 });

    const openRect = await page.evaluate((id) => {
      const h1 = document.querySelector("h1")?.getBoundingClientRect();
      const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`)?.getBoundingClientRect();
      return { h1Left: Math.round(h1.left), h1Top: Math.round(h1.top), rowLeft: Math.round(row.left), rowTop: Math.round(row.top) };
    }, existingWaiting.id);
    t.assert.deepEqual(openRect, beforeRect, "Item 1 / C2: left heading and row do not shift when new-goal side chat opens");
    await assertNoOverflow(t, page, "desktop-new-blank");
    await saveProof(t, page, "01-new-blank-1440.png", "1440 新建空白：点「新建目标」直接右侧打开，光标在输入框，左侧零移位");

    // Close before typing -> focus returns to "新建目标" button and left rect unchanged
    await sideChat.getByRole("button", { name: "关闭聊天" }).click();
    await sideChat.waitFor({ state: "detached", timeout: 10_000 });
    const closedRect = await page.evaluate((id) => {
      const h1 = document.querySelector("h1")?.getBoundingClientRect();
      const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`)?.getBoundingClientRect();
      return { h1Left: Math.round(h1.left), h1Top: Math.round(h1.top), rowLeft: Math.round(row.left), rowTop: Math.round(row.top) };
    }, existingWaiting.id);
    t.assert.deepEqual(closedRect, beforeRect, "Item 1 / C2: left column unchanged after closing new-goal side chat");
    t.assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "新建目标", "Closing blank new-goal chat restores focus to New goal button");

    // ---- 5. Draft persistence, switching to another goal, Start Over + Undo ----
    await newGoalBtn.click();
    await sideChat.waitFor({ timeout: 15_000 });
    const textarea = sideChat.locator('textarea[name="message"]');
    await textarea.fill("先聊聊季度复盘的想法");
    await textarea.press("Enter");
    await sideChat.getByText("已记下：先聊聊季度复盘的想法").waitFor({ timeout: 15_000 });

    // Close before starting -> reopen New goal -> resumes unfinished draft!
    await sideChat.getByRole("button", { name: "关闭聊天" }).click();
    await sideChat.waitFor({ state: "detached", timeout: 10_000 });
    await newGoalBtn.click();
    await sideChat.getByText("已记下：先聊聊季度复盘的想法").waitFor({ timeout: 15_000 });

    // Switch to existing goal's Discuss while draft is unfinished -> then reopen New goal -> draft still preserved!
    const waitingLi = waitingRow.locator("xpath=ancestor::li[1]");
    await waitingLi.hover();
    await waitingLi.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "讨论", exact: true }).click();
    await sideChat.getByText("先联系哪家客户？").waitFor({ timeout: 15_000 });
    await newGoalBtn.click();
    await sideChat.getByText("已记下：先聊聊季度复盘的想法").waitFor({ timeout: 15_000 });

    // Click "重新开始" -> clears to empty -> click "撤销" -> restores draft!
    await sideChat.getByRole("button", { name: "重新开始" }).click();
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    const undoBtn = page.locator("[data-sonner-toast]").getByRole("button", { name: "撤销" });
    await undoBtn.waitFor({ timeout: 10_000 });
    await undoBtn.click();
    await sideChat.getByText("已记下：先聊聊季度复盘的想法").waitFor({ timeout: 15_000 });

    // Start over again and let it stay cleared for clean plan-card test
    await sideChat.getByRole("button", { name: "重新开始" }).click();
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });

    // ---- 2. Click "Start": zero ChatView remount mid-stream, full reply completes, row #1 + ~2.4s highlight (L8), continue chatting, safe Back ----
    await textarea.fill("帮我在月底前约 10 场客户访谈");
    await textarea.press("Enter");
    const planCardEl = sideChat.locator('[data-slot="goal-plan-card"]');
    await planCardEl.waitFor({ timeout: 15_000 });
    await saveProof(t, page, "02-new-plan-1440.png", "1440 出方案：右侧展示目标方案卡，左侧列表不变");

    // Mark current draft talk to hold stream completion until URL transitions to `?chat={id}`
    const currentDraftConv = await page.evaluate((orgId) => window.localStorage.getItem(`waka:new-goal:${orgId}`), team.id);
    t.assert.ok(currentDraftConv, "draft conversation stored in localStorage");
    talks.of(currentDraftConv).holdStream = true;

    // Hold every list answer until the highlight time has passed since the start, as on a slow connection.
    let releaseList;
    const listHeld = new Promise((resolve) => { releaseList = resolve; });
    await page.route(/\/api\/orgs\/[^/]+\/goals(\?|$)/, async (route) => {
      await listHeld;
      await route.continue();
    });

    // Capture exact DOM identities BEFORE clicking Start!
    await page.evaluate(() => {
      window.__sideChatNode = document.querySelector('[data-slot="goals-side-chat"]');
      window.__chatLogNode = document.querySelector('[data-slot="goals-side-chat"] [role="log"]');
      window.__composerNode = document.querySelector('[data-slot="goals-side-chat"] textarea[name="message"]');
    });

    await planCardEl.getByRole("button", { name: "批准并开始" }).click();

    // Wait for the 1.5s starting poll to detect `goalId` and replace URL to `?chat={id}` WHILE stream is still held!
    await page.waitForURL(
      (u) => u.pathname === "/goals" && Boolean(u.searchParams.get("chat")) && u.searchParams.get("chat") !== "new",
      { timeout: 15_000 },
    );
    const startedGoalId = new URL(page.url()).searchParams.get("chat");
    t.assert.equal(startedGoalId, createdInterviewGoalId, "URL replaced with newly created goal ID");

    // Verify ZERO remount of side chat, chat log, and composer!
    const sameNodes = await page.evaluate(() => ({
      sameShell: document.querySelector('[data-slot="goals-side-chat"]') === window.__sideChatNode,
      sameLog: document.querySelector('[data-slot="goals-side-chat"] [role="log"]') === window.__chatLogNode,
      sameComposer: document.querySelector('[data-slot="goals-side-chat"] textarea[name="message"]') === window.__composerNode,
    }));
    t.assert.deepEqual(
      sameNodes,
      { sameShell: true, sameLog: true, sameComposer: true },
      "Item 2: starting a goal MUST NOT remount side chat, chat log, or composer",
    );

    await page.waitForTimeout(3_000);
    t.assert.equal(await page.locator(`button[data-goal-row-key="goal:${startedGoalId}"]`).count(), 0, "the list has not caught up yet");
    releaseList();

    // Release the held stream -> verify FULL reply arrives intact!
    releaseStartStream?.();
    releaseStartStream = null;
    await sideChat.getByText("约好第一场后第一时间告诉你。").waitFor({ timeout: 15_000 });
    await sideChat.getByText("已开始！我会先从最近 30 天活跃客户里筛出首批名单，").waitFor();

    await page.locator(`button[data-goal-row-key="goal:${startedGoalId}"]`).waitFor({ timeout: 10_000 });
    // Verify new goal is row #1 (above existing waiting goal!) AND highlighted (`data-newly-created="true"`)!
    const firstRowKey = await page.locator("section[aria-labelledby='unified-goals-active-heading'] ul li button[data-goal-row-key]").first().getAttribute("data-goal-row-key");
    t.assert.equal(firstRowKey, `goal:${startedGoalId}`, "Item 2 / L8: newly created goal appears at row #1");
    const firstLi = page.locator("section[aria-labelledby='unified-goals-active-heading'] ul li").first();
    t.assert.equal(await firstLi.getAttribute("data-newly-created"), "true", "Item 2 / L8: newly created goal is highlighted");
    await saveProof(t, page, "03-new-started-1440.png", "1440 开始后：新目标出现在列表第一行并高亮，右侧无重挂载无缝继续同一对话");

    // Verify highlight clears after ~2.4s
    await page.waitForFunction(
      (id) => {
        const btn = document.querySelector(`button[data-goal-row-key="goal:${id}"]`);
        const li = btn?.closest("li");
        return Boolean(li && li.getAttribute("data-newly-created") !== "true");
      },
      startedGoalId,
      { timeout: 6_000 },
    );

    // Continue chatting in the exact same right side chat!
    await sideChat.locator('textarea[name="message"]').fill("继续补充一句");
    await sideChat.locator('textarea[name="message"]').press("Enter");
    await sideChat.getByText("收到，我会优先联系华东区客户。").waitFor({ timeout: 15_000 });

    // Verify Reload keeps started goal open, and Browser Back does NOT return to `?chat=new`!
    await page.reload();
    await sideChat.getByText("收到，我会优先联系华东区客户。").waitFor({ timeout: 30_000 });
    await page.goBack();
    await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("chat") !== "new", { timeout: 15_000 });
    t.assert.notEqual(new URL(page.url()).searchParams.get("chat"), "new", "Browser Back never returns to ?chat=new after Start");
    // The URL changes before the previous conversation loads. A second navigation can abort that history traversal in Firefox.
    await sideChat.getByText("先联系哪家客户？").waitFor({ timeout: 15_000 });

    // ---- 3. Rapid double-click on "Start" (P11 / E12): only 1 approval & exactly 1 goal in DB ----
    await page.goto(`${web.url}/goals`);
    await newGoalBtn.click();
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    await sideChat.locator('textarea[name="message"]').fill("测试双击开始");
    await sideChat.locator('textarea[name="message"]').press("Enter");
    const doubleCard = sideChat.locator('[data-slot="goal-plan-card"]');
    await doubleCard.waitFor({ timeout: 15_000 });
    // Fire two clicks synchronously in the same browser tick to stress double-click guard!
    await doubleCard.getByRole("button", { name: "批准并开始" }).evaluate((btn) => {
      btn.click();
      btn.click();
    });
    await sideChat.getByText("已开始「双击防重测试目标」。").waitFor({ timeout: 15_000 });
    t.assert.ok(doubleClickGoalId);
    // The reply can arrive before the new goal opens. Let that navigation finish before leaving the page.
    await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("chat") === doubleClickGoalId, { timeout: 15_000 });
    await sideChat.locator("header").getByText("双击防重测试目标", { exact: true }).waitFor({ timeout: 15_000 });
    t.assert.equal(doubleClickApprovals, 1, "Item 3 / P11 / E12: double-clicking Start sends exactly 1 approval");
    const [{ count: dbDoubleCount }] = await t.query(
      'SELECT count(*)::int AS count FROM reminder WHERE "organizationId" = $1 AND title = $2 AND "capMicros" IS NOT NULL',
      [team.id, "双击防重测试目标"],
    );
    t.assert.equal(dbDoubleCount, 1, "Item 3 / E12: database contains exactly 1 goal after double-clicking Start");

    // ---- 4. One-time reminder (P10 / E13): confirmation only, no plan card, goal list count unchanged ----
    await page.goto(`${web.url}/goals`);
    await waitingRow.waitFor({ timeout: 30_000 });
    const goalRowsBeforeReminder = await page.locator("button[data-goal-row-key^='goal:']").count();
    t.assert.ok(goalRowsBeforeReminder >= 3, `expected >= 3 existing goal rows before reminder, got ${goalRowsBeforeReminder}`);
    await newGoalBtn.click();
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    await sideChat.locator('textarea[name="message"]').fill("明天下午 3 点提醒我给客户发合同");
    await sideChat.locator('textarea[name="message"]').press("Enter");
    await sideChat.getByText("已经定好明天 15:00 提醒你给客户发合同").waitFor({ timeout: 15_000 });
    t.assert.equal(await sideChat.locator('[data-slot="goal-plan-card"]').count(), 0, "Item 4 / P10 / E13: one-time reminder shows no plan card");
    await page.waitForTimeout(400);
    t.assert.equal(
      await page.locator("button[data-goal-row-key^='goal:']").count(),
      goalRowsBeforeReminder,
      "Item 4 / E13: one-time reminder adds no goal row to list",
    );
    // The reminder itself joins the same list with its time, without a reload, and opens as that reminder.
    const [{ id: onceId }] = await t.query(`SELECT id FROM reminder WHERE "organizationId" = $1 AND title = '给客户发合同'`, [team.id]);
    const onceRow = page.locator(`section[aria-labelledby='unified-goals-active-heading'] button[data-goal-row-key="once:${onceId}"]`);
    await onceRow.waitFor({ timeout: 10_000 });
    const onceText = await onceRow.innerText();
    t.assert.match(onceText, /给客户发合同/);
    t.assert.match(onceText, /15:00/);
    await saveProof(t, page, "09-once-reminder-1440.png", "一次性提醒：右侧只回复已设好，左侧「进行中」出现这条提醒和时间");
    await onceRow.click();
    await page.waitForURL((u) => u.searchParams.get("task") === onceId, { timeout: 15_000 });
    const onceDialog = page.getByRole("dialog").filter({ hasText: "给客户发合同" });
    await onceDialog.waitFor({ timeout: 15_000 });
    t.assert.match(await onceDialog.innerText(), /15:00/);
    await saveProof(t, page, "10-once-reminder-open-1440.png", "点开就是同一条提醒");
    await page.keyboard.press("Escape");
    await onceDialog.waitFor({ state: "detached", timeout: 10_000 });
    await sideChat.getByRole("button", { name: "重新开始" }).click();
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });

    // ---- 6. Legacy links /goals/new and /goals/new?talk=... preserve other query params & hash ----
    await page.goto(`${web.url}/goals/new?from=email#top`);
    await page.waitForURL(
      (u) => u.pathname === "/goals" && u.searchParams.get("chat") === "new" && u.searchParams.get("from") === "email" && u.hash === "#top",
      { timeout: 30_000 },
    );
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "message", { timeout: 10_000 });

    await page.goto(`${web.url}/goals/new?talk=${linkedDraftConv}&from=activity`);
    await page.waitForURL(
      (u) =>
        u.pathname === "/goals" &&
        u.searchParams.get("chat") === "new" &&
        u.searchParams.get("talk") === linkedDraftConv &&
        u.searchParams.get("from") === "activity",
      { timeout: 30_000 },
    );
    await sideChat.getByText("好的，请问要覆盖哪些地区的客户？").waitFor({ timeout: 15_000 });

    // Clicking "New goal" while a linked draft is open leaves it: the chat goes back to this browser's own draft, as after a reload.
    const ownDraft = () => page.evaluate((orgId) => window.localStorage.getItem(`waka:new-goal:${orgId}`), team.id);
    const own = await ownDraft();
    t.assert.ok(own && own !== linkedDraftConv, "this browser has a draft of its own");
    const linkedMessages = talks.of(linkedDraftConv).messages.length;
    await newGoalBtn.click();
    await page.waitForURL((u) => u.searchParams.get("chat") === "new" && !u.searchParams.has("talk"), { timeout: 15_000 });
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    await sideChat.locator('textarea[name="message"]').fill("写进自己的草稿");
    await sideChat.locator('textarea[name="message"]').press("Enter");
    await sideChat.getByText("已记下：写进自己的草稿").waitFor({ timeout: 15_000 });
    t.assert.equal(talks.of(own).messages.length, 2, "the message goes to this browser's own draft");
    t.assert.equal(talks.of(linkedDraftConv).messages.length, linkedMessages, "the linked draft gets nothing");
    await page.reload();
    await sideChat.getByText("已记下：写进自己的草稿").waitFor({ timeout: 30_000 });
    t.assert.equal(await ownDraft(), own, "a reload keeps the same draft");

    // Start over and Undo on a linked draft: the draft on screen is the one a reload opens.
    await page.goto(`${web.url}/goals?chat=new&talk=${linkedDraftConv}`);
    await sideChat.getByText("好的，请问要覆盖哪些地区的客户？").waitFor({ timeout: 30_000 });
    await sideChat.getByRole("button", { name: "重新开始" }).click();
    await page.waitForURL((u) => u.searchParams.get("chat") === "new" && !u.searchParams.has("talk"), { timeout: 15_000 });
    await sideChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
    const cleared = await ownDraft();
    t.assert.ok(cleared && cleared !== own && cleared !== linkedDraftConv, "Start over begins a new draft");
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "撤销" }).click();
    await sideChat.getByText("好的，请问要覆盖哪些地区的客户？").waitFor({ timeout: 15_000 });
    t.assert.equal(await ownDraft(), linkedDraftConv, "Undo makes the linked draft this browser's own");
    await page.reload();
    await sideChat.getByText("好的，请问要覆盖哪些地区的客户？").waitFor({ timeout: 30_000 });

    // The goal list does not load: say so, keep the address, and open the linked draft once a retry works.
    const goalList = /\/api\/orgs\/[^/]+\/goals(\?|$)/;
    const offline = (route) => route.abort();
    await page.route(goalList, offline);
    await page.goto(`${web.url}/goals/new?talk=${linkedDraftConv}&from=activity#top`);
    const listError = page.getByRole("alert").filter({ has: page.getByRole("button", { name: "重试" }) });
    await listError.waitFor({ timeout: 30_000 });
    t.assert.ok(page.url().endsWith(`/goals/new?talk=${linkedDraftConv}&from=activity#top`), "a failed list keeps the link");
    await saveProof(t, page, "08-list-error-1440.png", "目标列表加载失败：显示错误和重试，链接不变");
    await page.unroute(goalList, offline);
    await listError.getByRole("button", { name: "重试" }).click();
    await page.waitForURL(
      (u) => u.pathname === "/goals" && u.searchParams.get("talk") === linkedDraftConv && u.searchParams.get("from") === "activity" && u.hash === "#top",
      { timeout: 30_000 },
    );
    await sideChat.getByText("好的，请问要覆盖哪些地区的客户？").waitFor({ timeout: 15_000 });

    // ---- 7. Medium (1024px) & Mobile (390px): items 1, 2, 5, 6 including Esc, Back, focus, screenshots ----
    for (const [label, viewport, touch] of [
      ["1024", MEDIUM_1024, false],
      ["390", MOBILE, true],
    ]) {
      const narrow = await t.page(ada, { viewport, touch, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
      await talks.mount(narrow, answer);
      await narrow.goto(`${web.url}/goals`);
      const narrowNewBtn = narrow.getByRole("button", { name: "新建目标" });
      await narrowNewBtn.waitFor({ timeout: 60_000 });

      // Clear local draft so blank state screenshot is fresh
      await narrow.evaluate((orgId) => window.localStorage.removeItem(`waka:new-goal:${orgId}`), team.id);

      await narrowNewBtn.click();
      const narrowChat = narrow.locator('[data-slot="goals-side-chat"][data-mode="fullscreen"]');
      await narrowChat.waitFor({ timeout: 15_000 });
      await narrowChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
      await narrow.waitForFunction(() => document.activeElement?.getAttribute("name") === "message", { timeout: 10_000 });
      await assertNoOverflow(t, narrow, `${label}-new-blank`);
      if (label === "390") {
        await saveProof(t, narrow, "04-new-blank-390.png", "390 手机新建空白：全屏打开，左上角返回，光标在输入框");
      } else {
        await saveProof(t, narrow, "07-new-1024.png", "1024 中等宽度新建空白：全屏打开，左上角返回");
      }

      // Esc closes fullscreen new-goal chat and restores focus to New goal button
      await narrow.keyboard.press("Escape");
      await narrowChat.waitFor({ state: "detached", timeout: 10_000 });
      t.assert.equal(await narrow.evaluate(() => document.activeElement?.textContent?.trim()), "新建目标", `${label}: Esc restores focus to New goal button`);

      // Reopen -> send message -> Back closes -> reopen resumes draft!
      await narrowNewBtn.click();
      await narrowChat.waitFor({ timeout: 15_000 });
      const narrowInput = narrowChat.locator('textarea[name="message"]');
      await narrowInput.fill(`窄屏新建目标 ${label}`);
      await narrowInput.press("Enter");
      const narrowPlan = narrowChat.locator('[data-slot="goal-plan-card"]');
      await narrowPlan.waitFor({ timeout: 15_000 });
      if (label === "390") {
        await saveProof(t, narrow, "05-new-plan-390.png", "390 手机出方案：全屏展示方案卡与输入框");
      }

      // Back button returns to list -> reopen resumes the exact plan card!
      await narrowChat.getByRole("button", { name: "返回" }).click();
      await narrowChat.waitFor({ state: "detached", timeout: 10_000 });
      await narrowNewBtn.click();
      await narrowPlan.waitFor({ timeout: 15_000 });

      // Legacy /goals/new?talk= on narrow screen
      await narrow.goto(`${web.url}/goals/new?talk=${linkedDraftConv}&from=${label}`);
      await narrow.waitForURL(
        (u) => u.pathname === "/goals" && u.searchParams.get("chat") === "new" && u.searchParams.get("talk") === linkedDraftConv && u.searchParams.get("from") === label,
        { timeout: 30_000 },
      );
      await narrowChat.getByText("好的，请问要覆盖哪些地区的客户？").waitFor({ timeout: 15_000 });

      // Click Start on mobile 390 -> stays in fullscreen chat without remount, then Back returns to list
      if (label === "390") {
        await narrowChat.getByRole("button", { name: "返回" }).click();
        await narrowChat.waitFor({ state: "detached", timeout: 10_000 });
        await narrowNewBtn.click();
        await narrowPlan.waitFor({ timeout: 15_000 });
        await narrow.evaluate(() => {
          window.__narrowLogNode = document.querySelector('[data-slot="goals-side-chat"] [role="log"]');
        });
        await narrowPlan.getByRole("button", { name: "批准并开始" }).click();
        await narrow.waitForURL(
          (u) => u.pathname === "/goals" && Boolean(u.searchParams.get("chat")) && u.searchParams.get("chat") !== "new",
          { timeout: 15_000 },
        );
        await narrowChat.getByText("我会先发送首轮同步，收到回复后第一时间告诉你。").waitFor({ timeout: 15_000 });
        await narrowChat.getByText("只有你能看到").waitFor({ timeout: 15_000 });
        t.assert.equal(
          await narrow.evaluate(() => document.querySelector('[data-slot="goals-side-chat"] [role="log"]') === window.__narrowLogNode),
          true,
          "390: starting a goal does not remount fullscreen chat log",
        );
        await saveProof(t, narrow, "06-new-started-390.png", "390 手机开始后：顶栏更新为目标名与可见范围，无重挂载继续同一对话");
        await narrowChat.getByRole("button", { name: "返回" }).click();
        await narrowChat.waitFor({ state: "detached", timeout: 10_000 });
      }

      t.assert.deepEqual(narrow.errors.filter((e) => !/404/.test(e)), [], `${label}: no unexpected page errors`);
      await narrow.close();
    }

    // ---- 8. Continuous Video Recording: New goal -> type -> plan card -> Start -> list row #1 highlights & right continues ----
    if (PROOF_DIR) {
      const demoPage = await t.page(ada, {
        viewport: DESKTOP,
        timezoneId: "Asia/Shanghai",
        locale: "zh-CN",
        recordVideo: { dir: PROOF_DIR, size: DESKTOP },
      });
      await talks.mount(demoPage, answer);
      await demoPage.goto(`${web.url}/goals`);
      await demoPage.locator(`[data-goal-row-key="goal:${existingWaiting.id}"]`).waitFor({ timeout: 60_000 });
      await demoPage.evaluate((orgId) => window.localStorage.removeItem(`waka:new-goal:${orgId}`), team.id);
      await demoPage.waitForTimeout(400);
      await demoPage.getByRole("button", { name: "新建目标", exact: true }).click();
      const demoChat = demoPage.locator('[data-slot="goals-side-chat"]');
      await demoChat.getByText("想要什么结果？").waitFor({ timeout: 15_000 });
      await demoPage.waitForTimeout(400);
      const demoInput = demoChat.locator('textarea[name="message"]');
      await demoInput.fill("帮我在月底前约 10 场客户访谈");
      await demoPage.waitForTimeout(300);
      await demoInput.press("Enter");
      const demoPlan = demoChat.locator('[data-slot="goal-plan-card"]');
      await demoPlan.waitFor({ timeout: 15_000 });
      await demoPage.waitForTimeout(500);
      await demoPlan.getByRole("button", { name: "批准并开始" }).click();
      await demoPage.waitForURL(
        (u) => u.pathname === "/goals" && Boolean(u.searchParams.get("chat")) && u.searchParams.get("chat") !== "new",
        { timeout: 15_000 },
      );
      await demoChat.getByText("约好第一场后第一时间告诉你。").waitFor({ timeout: 15_000 });
      await demoPage.waitForTimeout(900);
      await demoInput.fill("继续补充一句");
      await demoInput.press("Enter");
      await demoChat.getByText("收到，我会优先联系华东区客户。").waitFor({ timeout: 15_000 });
      await demoPage.waitForTimeout(600);
      const video = demoPage.video();
      await demoPage.close();
      if (video) {
        const videoPath = await video.path();
        await copyFile(videoPath, join(PROOF_DIR, "new-goal-flow.webm"));
      }
    }

    t.assert.ok(startPlanApprovals >= 1, "at least one plan approval ran");
    t.assert.deepEqual(page.errors.filter((e) => !/404/.test(e)), [], "desktop: no unexpected page errors");
  } finally {
    releaseStartStream?.();
    await web.stop();
  }
}, { timeout: 420_000 });

test("unified goals new-in-side-chat: webGoals=false hides entry and redirects /goals/new and /goals?chat=new back to /goals", async (t) => {
  const ada = await t.user("陈明");
  const team = await t.team(ada, "北极星团队");
  await t.query(`UPDATE "user" SET locale = 'zh', "timeZone" = 'Asia/Shanghai', "emailVerified" = true WHERE id = $1`, [ada.userId]);

  const web = await t.stack.startWeb("unified-goals-no-web-goals", {
    WAKA_FLAG_UNIFIED_GOALS: "1",
    WAKA_FLAG_WEB_GOALS: "0",
  });

  try {
    const page = await t.page(ada, { viewport: DESKTOP, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
    await page.goto(`${web.url}/goals`);
    await page.getByRole("heading", { level: 1, name: "目标" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.getByRole("button", { name: "新建目标" }).count(), 0, "New goal button hidden when webGoals === false");

    await page.goto(`${web.url}/goals/new`);
    await page.waitForURL((u) => u.pathname === "/goals" && !u.searchParams.has("chat"), { timeout: 30_000 });
    t.assert.equal(await page.locator('[data-slot="goals-side-chat"]').count(), 0, "/goals/new returns to /goals without side chat when webGoals === false");

    await page.goto(`${web.url}/goals?chat=new`);
    await page.waitForURL((u) => u.pathname === "/goals" && !u.searchParams.has("chat"), { timeout: 30_000 });
    t.assert.equal(await page.locator('[data-slot="goals-side-chat"]').count(), 0, "/goals?chat=new stripped back to /goals when webGoals === false");

    t.assert.deepEqual(page.errors.filter((e) => !/404/.test(e)), [], "no unexpected page errors");
  } finally {
    await web.stop();
  }
}, { timeout: 180_000 });
