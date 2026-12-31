// Unified Goals page (behind WAKA_FLAG_UNIFIED_GOALS): merged list, URL modals, Automations overview, legacy redirects,
// and unchanged flag-off behavior. Covers E1–E4, E6, E26 plus desktop/mobile/dark visual verification.
import { randomUUID } from "node:crypto";
import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { seedDocHtml, test } from "../harness.mjs";

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const CREDIT = 2_500;
const PROOF_DIR = process.env.WAKA_PROOF_DIR || "";
const FIXES_PROOF_DIR = process.env.WAKA_FIXES_PROOF_DIR || "";
const SYSTEM_PAUSED_PROOF_DIR = process.env.WAKA_SYSTEM_PAUSED_PROOF_DIR || "";

const hoursFromNow = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

async function saveProof(t, page, filename, caption, { fullPage = false, dir = PROOF_DIR } = {}) {
  await t.screenshot(page, filename.replace(/\.png$/, ""), { caption, fullPage });
  if (dir) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, filename), fullPage });
  }
}

async function assertNoOverflow(t, page, label) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  t.assert.ok(fits, `${label}: horizontal overflow detected`);
}

async function seedUnifiedWorkspace(t) {
  const ada = await t.user("陈明");
  const team = await t.team(ada, "北极星团队");
  const bob = await t.member(ada, team, "许宁");
  const lin = await t.member(ada, team, "林悦");

  const memberIdOf = async (user) =>
    (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const members = new Map([
    [ada, await memberIdOf(ada)],
    [bob, await memberIdOf(bob)],
    [lin, await memberIdOf(lin)],
  ]);

  const doc = await seedDocHtml(t, team.id, ada.userId, "访谈安排", "<h1>访谈安排</h1><p>已约好 4 场客户访谈。</p>");

  let seq = 0;
  async function seedGoal(user, { title, status = "active", board, next = null, cap = 500, spent = 0, visibility = "personal", createdHoursAgo = 12, participants = [] }) {
    const chatId = randomUUID();
    const id = randomUUID();
    const conv = randomUUID();
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [chatId, team.id, "web", `web:${members.get(user)}:${conv}`, "p2p", members.get(user)],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
        kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'once',date_trunc('minute',now()),'conversation','Asia/Shanghai',now()-$12*interval '1 hour',now()-$13*interval '1 minute')`,
      [id, team.id, user.userId, chatId, title, board.doneWhen ?? title, cap * CREDIT, JSON.stringify({ log: [], ...board }), status, next, visibility, createdHoursAgo, ++seq],
    );
    for (const person of participants) {
      await t.query(
        'INSERT INTO chat_participant ("organizationId","chatId","memberId") VALUES ($1,$2,$3)',
        [team.id, chatId, members.get(person)],
      );
    }
    if (spent > 0) {
      const turn = randomUUID();
      await t.query(
        `INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd") VALUES
         ($1,$2,$3,'user','[]',NULL,$1,NULL), ('eve-'||$1,$2,$3,'user','[]',NULL,'eve-'||$1,NULL), ($4,$2,$3,'assistant','[]','done','eve-'||$1,$5)`,
        [turn, team.id, chatId, randomUUID(), spent * CREDIT],
      );
      await t.query(
        'INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","messageId") VALUES ($1,$2,now(),$3)',
        [randomUUID(), id, turn],
      );
    }
    return id;
  }

  async function seedReminder(user, { title, instruction, kind, minuteOfDay = 540, weekdays = [1], localStart = null, nextRunAt = null, status = "active", visibility = "personal", nextHours = 24, runs = [] }) {
    const id = randomUUID();
    const isOnce = kind === "once";
    const resolvedLocalStart = isOnce ? (localStart ?? "2027-01-02 15:00:00") : null;
    const resolvedNextRunAt = status === "active" ? (nextRunAt ?? hoursFromNow(nextHours)) : null;
    const webChatId = randomUUID();
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,\'web\',$3,\'p2p\',$4)',
      [webChatId, team.id, `web:${members.get(user)}:task-${id}`, members.get(user)],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"localStart","minuteOfDay","weekdays","timeZone",status,"nextRunAt",visibility,"contextMode","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Asia/Shanghai',$11,$12,$13,'task',now()-$14*interval '1 hour',now())`,
      [
        id,
        team.id,
        user.userId,
        webChatId,
        title,
        instruction,
        kind,
        resolvedLocalStart,
        isOnce ? null : minuteOfDay,
        isOnce ? [] : weekdays,
        status,
        resolvedNextRunAt,
        visibility,
        ++seq,
      ],
    );
    const runIds = [];
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      const occId = randomUUID();
      runIds.push(occId);
      let msgId = null;
      if (r.text) {
        msgId = randomUUID();
        const parts = [{
          type: "tool-post_message",
          toolCallId: occId,
          state: "output-available",
          input: { message: r.text },
          output: { ok: true },
        }];
        await t.query(
          `INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","finishedAt") VALUES
           ($1,$2,$3,'user','[]',NULL,$1,NULL), ($4,$2,$3,'assistant',$5,'done',$1,now())`,
          [msgId, team.id, webChatId, randomUUID(), JSON.stringify(parts)],
        );
      }
      await t.query(
        `INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","executedAt",status,error,trigger,"messageId")
         VALUES ($1,$2,$3,$3,$4,$5,'schedule',$6)`,
        [occId, id, hoursFromNow(-(i + 1) * 24), r.status === "delivered" ? "completed" : r.status, r.error ?? null, msgId],
      );
    }
    return { id, runIds };
  }

  async function seedEvent(user, { title, instruction, scriptSource = null }) {
    const created = await t.api(user, `/api/orgs/${team.id}/event-triggers`, {
      method: "POST",
      body: {
        name: "订单系统",
        title,
        instruction,
        handlerType: scriptSource ? "script" : "agent",
        ...(scriptSource ? { scriptSource } : {}),
        deliveryChannel: "web",
      },
    });
    return created.handlerId;
  }

  // Ada's active finite goal waiting on an answer (with deliverable doc link and multi-day logs)
  const interviewGoalId = await seedGoal(ada, {
    title: "约 10 场客户访谈",
    createdHoursAgo: 48,
    next: hoursFromNow(6),
    board: {
      doneWhen: "月底前完成 10 位客户访谈预约",
      plan: [
        { step: "整理目标客户名单", done: true },
        { step: "发出首批邀约邮件", done: true },
        { step: "确认前 5 位时间", done: false },
        { step: "补齐剩余 5 位访谈", done: false },
        { step: "汇总访谈日程", done: false },
      ],
      progress: "已约好 4 / 10 场",
      waitingFor: "Robin 只有周六有空",
      waitingSince: hoursFromNow(-30),
      result: null,
      log: [
        { at: hoursFromNow(-30), text: "整理好 12 位目标客户名单并更新 [访谈安排](/p/" + doc.id + ")" },
        { at: hoursFromNow(-6), text: "约好 2 场：Mina 1 月 8 日，陈立 1 月 12 日" },
      ],
    },
  });

  // Ada's shared finite goal
  const quoteGoalId = await seedGoal(ada, {
    title: "跟进 4 封没回的报价",
    createdHoursAgo: 36,
    next: hoursFromNow(12),
    participants: [bob, lin],
    board: {
      doneWhen: "4 位客户全部明确答复",
      plan: [
        { step: "发送首轮跟进", done: true },
        { step: "处理客户补充问题", done: false },
      ],
      progress: "2 / 4 家已答复",
      log: [{ at: hoursFromNow(-12), text: "已收到 2 家客户答复" }],
    },
  });

  // Ada's credits-exhausted goal (E3: stays in In progress with "积分用完了，等你加")
  const creditsGoalId = await seedGoal(ada, {
    title: "整理季度客户名单",
    status: "paused",
    cap: 100,
    spent: 120,
    createdHoursAgo: 2,
    board: {
      doneWhen: "汇总本季度 50 位重点客户",
      plan: [
        { step: "导出 CRM 客户", done: true },
        { step: "补齐联系人邮箱", done: false },
      ],
      progress: "已整理 28 / 50 位",
    },
  });

  // Ada's completed goal (for E5 / reopen check via PATCH /goals/{id} { action: "reopen" })
  const doneGoalId = await seedGoal(ada, {
    title: "回复 Q4 客户问卷",
    status: "completed",
    createdHoursAgo: 60,
    board: {
      doneWhen: "回复全部问卷反馈",
      plan: [{ step: "发送感谢邮件", done: true }],
      progress: "已全部完成",
      result: "全部 12 份问卷均已回复完毕。",
    },
  });

  // Ada's private goal (for E26 unauthorized access check by Bob)
  const privateGoalId = await seedGoal(ada, {
    title: "个人季度复盘（仅自己）",
    createdHoursAgo: 20,
    visibility: "personal",
    board: {
      doneWhen: "整理完个人复盘",
      plan: [{ step: "汇总成果", done: false }],
      progress: "准备开始",
    },
  });

  // Ada's recurring weekly task with a real delivery-failure code (E1, E6, O1)
  // Next Monday 09:00 Asia/Shanghai matches weekdays=[1], minuteOfDay=540.
  const nextMondayShanghai = (() => {
    const now = new Date();
    // Asia/Shanghai is UTC+8 without DST.
    const shanghai = new Date(now.getTime() + 8 * 3_600_000);
    const dow = shanghai.getUTCDay(); // 0=Sun, 1=Mon
    const daysAhead = dow === 1 && shanghai.getUTCHours() < 9 ? 0 : ((8 - dow) % 7) || 7;
    return new Date(Date.UTC(shanghai.getUTCFullYear(), shanghai.getUTCMonth(), shanghai.getUTCDate() + daysAhead, 1, 0, 0)).toISOString();
  })();
  const weeklyTask = await seedReminder(ada, {
    title: "销售周报",
    instruction: "每周一汇总上周成交金额和新增商机，发到销售群。",
    kind: "weekly",
    minuteOfDay: 540,
    weekdays: [1],
    nextRunAt: nextMondayShanghai,
    runs: [
      { status: "failed", error: "slack_task_audience_unavailable", text: null },
      { status: "delivered", text: "上周新增 12 个商机，成交 3 笔，总金额 28 万元。" },
    ],
  });

  // Ada's recurring daily task (E4 checkbox + 6s undo + task modal + duplicate)
  // Next 09:00 Asia/Shanghai matches "每天 09:00" (01:00 UTC).
  const nextDailyNineShanghai = (() => {
    const shanghai = new Date(Date.now() + 8 * 3_600_000);
    const addDays = shanghai.getUTCHours() >= 9 ? 1 : 0;
    return new Date(Date.UTC(shanghai.getUTCFullYear(), shanghai.getUTCMonth(), shanghai.getUTCDate() + addDays, 1, 0, 0)).toISOString();
  })();
  const dailyTask = await seedReminder(ada, {
    title: "行业新闻摘要",
    instruction: "每天早上 9 点整理 3 条最重要的行业动态。",
    kind: "weekly",
    minuteOfDay: 540,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    nextRunAt: nextDailyNineShanghai,
    runs: [
      { status: "delivered", text: "今日精选 3 条行业新闻：1. AI 代理进入企业办公流程..." },
      { status: "delivered", text: "昨日精选 3 条行业新闻：云基础设施成本继续下降。" },
    ],
  });

  // Ada's event automation with script (E1, O6)
  const eventTaskId = await seedEvent(ada, {
    title: "大额订单提醒",
    instruction: "有超过 1 万元的订单时立即通知我。",
    scriptSource: "export default function handle(event) {\n  if (event.amount >= 10000) return { notify: true };\n  return null;\n}",
  });

  // Ada's one-time reminder (E1 excluded from /goals, O3 last in /reminders, E6 redirect)
  // localStart is stored in wall-clock local time (Asia/Shanghai 15:00) and nextRunAt is the matching UTC instant (07:00Z).
  const onceDateShanghai = (() => {
    const shanghai = new Date(Date.now() + 8 * 3_600_000 + 3 * 86_400_000);
    const y = shanghai.getUTCFullYear();
    const m = String(shanghai.getUTCMonth() + 1).padStart(2, "0");
    const d = String(shanghai.getUTCDate()).padStart(2, "0");
    return {
      localStart: `${y}-${m}-${d} 15:00:00`,
      nextRunAt: new Date(Date.UTC(y, shanghai.getUTCMonth(), shanghai.getUTCDate(), 7, 0, 0)).toISOString(),
    };
  })();
  const onceTask = await seedReminder(ada, {
    title: "给 Robin 打电话",
    instruction: "提醒我下午 3 点给 Robin 回电话确认周六访谈时间。",
    kind: "once",
    localStart: onceDateShanghai.localStart,
    nextRunAt: onceDateShanghai.nextRunAt,
  });

  // Ada's user-paused recurring task (E2 appears in Completed)
  const pausedTask = await seedReminder(ada, {
    title: "每月核对报销明细",
    instruction: "每月最后一天整理报销单据。",
    kind: "weekly",
    minuteOfDay: 1080,
    weekdays: [5],
    status: "paused",
  });

  // Colleague (Bob)'s team-visible goal
  const teamGoalBobId = await seedGoal(bob, {
    title: "1 月 20 日客户沙龙",
    visibility: "org",
    createdHoursAgo: 30,
    board: {
      doneWhen: "确认 30 位到场嘉宾",
      plan: [
        { step: "确定场地", done: true },
        { step: "确认嘉宾名单", done: false },
      ],
      progress: "已确认 18 / 30 人",
      waitingFor: "选哪个场地",
      waitingSince: hoursFromNow(-3),
    },
  });

  // Colleague (Lin)'s goal shared specifically with Ada
  const teamGoalLinId = await seedGoal(lin, {
    title: "做完新人培训课件",
    visibility: "personal",
    participants: [ada],
    createdHoursAgo: 24,
    board: {
      doneWhen: "完成全部 6 节课件",
      plan: [
        { step: "完成前三节", done: true },
        { step: "完成剩余三节", done: false },
      ],
      progress: "做好 3 / 6 节",
    },
  });

  return {
    ada,
    bob,
    lin,
    team,
    interviewGoalId,
    quoteGoalId,
    creditsGoalId,
    doneGoalId,
    privateGoalId,
    weeklyTask,
    dailyTask,
    eventTaskId,
    onceTask,
    pausedTask,
    teamGoalBobId,
    teamGoalLinId,
    seedGoal,
  };
}

test(
  "unified-goals off keeps legacy pages unchanged; unified-goals on passes E1-E4, E6, E26 with desktop/mobile/dark proof",
  async (t) => {
    const ws = await seedUnifiedWorkspace(t);
    const markStarterRewardsSeen = async (p) => {
      await p.addInitScript((orgId) => {
        window.localStorage.setItem(`waka:starter-rewards-seen:${orgId}`, JSON.stringify(["signup", "slack", "chat_app", "team"]));
      }, ws.team.id);
    };

    // ---- 1. Flag OFF (default): verify zero change & capture BEFORE screenshots ----
    const pageOff = await t.page(ws.ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
    await markStarterRewardsSeen(pageOff);
    await pageOff.goto("/goals");
    await pageOff.getByRole("link", { name: "新建目标" }).waitFor({ timeout: 60_000 });
    await pageOff.locator('[data-sidebar="menu"]').getByRole("link", { name: "自动任务" }).waitFor();
    await saveProof(t, pageOff, "01-before-goals.png", "改前：开关关闭时的目标页与侧栏（含自动任务入口）");

    await pageOff.goto("/reminders");
    await pageOff.getByRole("button", { name: "新建任务" }).waitFor({ timeout: 60_000 });
    await pageOff.getByText("销售周报").waitFor({ timeout: 30_000 });
    await saveProof(t, pageOff, "02-before-reminders.png", "改前：开关关闭时的自动任务页（含日历、状态筛选与新建按钮）");

    // ---- 2. Flag ON: start dedicated web instance with WAKA_FLAG_UNIFIED_GOALS=1 & WAKA_BILLING=1 ----
    const web = await t.stack.startWeb("unified-goals-on", { WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_BILLING: "1" });
    try {
      // Pre-warm Turbopack route compilation before opening the recorded page so slow dev-mode cold compiles
      // never race the browser's 60s request timeout or stall the walkthrough video.
      for (const route of [
        "/goals",
        "/reminders",
        `/api/orgs/${ws.team.id}/goals`,
        `/api/orgs/${ws.team.id}/reminders`,
        `/api/orgs/${ws.team.id}/event-triggers`,
      ]) {
        await fetch(`${web.url}${route}`).catch(() => undefined);
      }

      const page = await t.page(ws.ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await markStarterRewardsSeen(page);
      await page.goto(`${web.url}/goals`);

      // E1: Sidebar has no "自动任务" and no count badge on "目标"
      await page.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 120_000 });
      await page.getByRole("heading", { name: "目标", level: 1 }).waitFor();
      const sidebarLinks = page.locator('[data-sidebar="menu"]').getByRole("link");
      t.assert.equal(await sidebarLinks.filter({ hasText: "自动任务" }).count(), 0, "E1: sidebar hides Automations");
      const goalsNavText = await sidebarLinks.filter({ hasText: "目标" }).innerText();
      t.assert.equal(goalsNavText.trim(), "目标", "E1/V2: Goals menu item shows no count badge");

      // E1: Active list contains finite goals + recurring tasks + event automation, NOT one-time reminder
      await page.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor();
      await page.getByRole("button", { name: /销售周报/ }).waitFor();
      await page.getByRole("button", { name: /行业新闻摘要/ }).waitFor();
      await page.getByRole("button", { name: /大额订单提醒/ }).waitFor();
      // E3: Credits-exhausted goal remains in Active with "积分用完了，等你加"
      await page.getByRole("button", { name: /整理季度客户名单/ }).waitFor();
      await page.getByText("积分用完了，等你加").waitFor();
      await page.getByText("结果发不出去，等你处理").waitFor();
      t.assert.equal(await page.getByText("给 Robin 打电话").count(), 0, "E1: one-time reminder excluded from Goals list");

      // Waiting item appears first in active list (L4)
      const activeTitles = await page.locator("section[aria-labelledby='unified-goals-active-heading'] li button[data-goal-row-key]").allInnerTexts();
      t.assert.ok(activeTitles[0].includes("约 10 场客户访谈"), "L4: waiting goal sorted first");

      // "我能帮你完成" shows 4 categories + "其他事，直接跟我说"
      await page.getByRole("button", { name: "销售和增长" }).waitFor();
      await page.getByRole("link", { name: "其他事，直接跟我说" }).waitFor();
      await assertNoOverflow(t, page, "desktop-list");
      await saveProof(t, page, "03-after-list.png", "改后：合并后的「目标」列表（进行中、折叠的已完成、四大类与直接说）");

      // E2: User-paused task + completed goal appear under collapsed "已完成 N"
      const completedToggle = page.getByRole("button", { name: /已完成 2/ });
      await completedToggle.waitFor();
      await completedToggle.click();
      await page.getByRole("button", { name: /每月核对报销明细/ }).waitFor();
      await page.getByRole("button", { name: /回复 Q4 客户问卷/ }).waitFor();
      await page.getByRole("link", { name: "其他事，直接跟我说" }).scrollIntoViewIfNeeded();
      await saveProof(t, page, "04-after-completed-expanded.png", "改后：展开「已完成」，用户暂停的旧任务与已完成目标均可放回进行中");
      await page.evaluate(() => window.scrollTo(0, 0));

      // Capture clean modal proofs BEFORE toast-generating checkbox mutations so no toast overlaps the dialog.
      // Modal 1: Finite Goal modal (?goal=) + D4 reverse day order + reload restoration + Esc focus return
      const interviewBtn = page.locator(`button[data-goal-row-key="goal:${ws.interviewGoalId}"]`);
      await interviewBtn.click();
      await page.waitForURL((u) => u.searchParams.get("goal") === ws.interviewGoalId);
      const goalDialog = page.getByRole("dialog");
      await goalDialog.getByText("产出").waitFor();
      await goalDialog.getByText("自动任务").waitFor();
      await goalDialog.getByText("动态").waitFor();
      // D4: Verify day headings are strictly reverse chronological (newest day first even when waitingSince is older).
      const dayHeadings = await goalDialog.locator("section h4").allInnerTexts();
      t.assert.ok(dayHeadings.length >= 2 && dayHeadings[0] !== dayHeadings[1], "D4: renders multiple activity day groups");
      await saveProof(t, page, "05-after-goal-modal.png", "改后：有终点的目标弹层（进度条、等你回答、产出文档、自动任务、按天倒序动态）");

      // Refresh restores the exact modal from URL, and closing via Esc returns focus to that goal row
      await page.reload();
      await page.getByRole("dialog").getByRole("heading", { name: "约 10 场客户访谈" }).waitFor({ timeout: 60_000 });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      t.assert.equal(new URL(page.url()).searchParams.get("goal"), null, "Esc clears ?goal= param");
      await page.waitForFunction(
        (expectedKey) => document.activeElement?.getAttribute("data-goal-row-key") === expectedKey,
        `goal:${ws.interviewGoalId}`,
        { timeout: 10_000 },
      );

      // Modal 2: Recurring task modal (?task=) + duplicate menu screenshot + Esc focus return (without & with reload)
      const dailyBtn = page.locator(`button[data-goal-row-key="schedule:${ws.dailyTask.id}"]`);
      await dailyBtn.click();
      await page.waitForURL((u) => u.searchParams.get("task") === ws.dailyTask.id);
      const taskDialog = page.getByRole("dialog");
      await taskDialog.getByText("每次的结果").waitFor();
      await taskDialog.getByText(/09:00/).first().waitFor();
      await taskDialog.getByRole("button", { name: "立即运行" }).waitFor();
      await saveProof(t, page, "06-after-task-modal.png", "改后：重复目标弹层（下次时间 09:00、发到、指令、每次的结果、立即运行）");

      // Open modal ··· menu to verify "复制" (remindersActionDuplicate) and capture 15-after-duplicate-menu.png
      await taskDialog.getByRole("button", { name: "更多" }).click();
      await page.getByRole("menuitem", { name: "复制" }).waitFor();
      await saveProof(t, page, "15-after-duplicate-menu.png", "改后：重复任务弹层「···」菜单含「复制」入口");
      await page.keyboard.press("Escape"); // close dropdown menu
      await page.keyboard.press("Escape"); // close modal
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.waitForFunction(
        (expectedKey) => document.activeElement?.getAttribute("data-goal-row-key") === expectedKey,
        `schedule:${ws.dailyTask.id}`,
        { timeout: 10_000 },
      );

      // Refresh on ?task= and close via Esc -> focus returns to that recurring task row
      await dailyBtn.click();
      await page.waitForURL((u) => u.searchParams.get("task") === ws.dailyTask.id);
      await page.reload();
      await page.getByRole("dialog").getByRole("heading", { name: "行业新闻摘要" }).waitFor({ timeout: 60_000 });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.waitForFunction(
        (expectedKey) => document.activeElement?.getAttribute("data-goal-row-key") === expectedKey,
        `schedule:${ws.dailyTask.id}`,
        { timeout: 10_000 },
      );

      // Direct URL to a completed goal whose row is hidden inside collapsed "已完成": Esc does not expand Completed or drop focus to BODY
      await page.goto(`${web.url}/goals?goal=${ws.doneGoalId}`);
      await page.getByRole("dialog").getByRole("heading", { name: "回复 Q4 客户问卷" }).waitFor({ timeout: 60_000 });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("role") === "tab" && document.activeElement?.getAttribute("aria-selected") === "true",
        undefined,
        { timeout: 10_000 },
      );
      t.assert.equal(await page.getByRole("button", { name: /已完成 2/ }).getAttribute("aria-expanded"), "false", "Hidden row fallback does not expand Completed");

      // Team tab: list, D7 colleague waiting copy, search & owner multi-select filter (T1–T3)
      // Captured BEFORE mutating tests so zero stale toasts appear and before/after use identical seed data.
      await page.getByRole("tab", { name: "团队" }).click();
      await page.getByRole("button", { name: /1 月 20 日客户沙龙/ }).waitFor();
      await page.getByText("等许宁回答：选哪个场地").waitFor();
      await page.getByRole("button", { name: /做完新人培训课件/ }).waitFor();
      await saveProof(t, page, "07-after-team.png", "改后：「团队」标签页（同事分享与全团队目标、等许宁回答文案与可见范围）");

      await page.getByRole("button", { name: /所有负责人/ }).click();
      await page.getByRole("option", { name: /许宁/ }).click();
      await page.getByText("1 个结果").waitFor();
      await saveProof(t, page, "08-after-team-filter.png", "改后：「团队」按负责人多选筛选与结果计数");
      await page.getByRole("button", { name: "清除" }).click();
      await page.keyboard.press("Escape");

      // Automations Overview via header ··· -> 自动任务 (L9, O1–O5)
      // Captured BEFORE mutating creditsGoalId so credits-paused goal (nextCheckAt: null) is verified live at top of Running!
      await page.getByRole("button", { name: "更多操作" }).first().click();
      await page.getByRole("menuitem", { name: "自动任务" }).click();
      await page.waitForURL((u) => u.pathname === "/reminders");
      await page.getByRole("heading", { name: "自动任务", level: 1 }).waitFor();
      await page.getByRole("button", { name: /销售周报/ }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /整理季度客户名单/ }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /给 Robin 打电话/ }).waitFor({ timeout: 30_000 });
      await page.getByText("正在读取团队数据").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
      t.assert.equal(await page.getByRole("button", { name: "新建任务" }).count(), 0, "O2: no New automation button in overview");
      t.assert.equal(await page.getByRole("tab", { name: "日历" }).count(), 0, "A4: calendar removed from overview");
      // Problem rows (credits-paused goal with nextCheckAt=null + failing weekly task) sit first; one-time reminder sits last.
      const overviewRows = await page.locator("section[aria-labelledby='overview-running-heading'] li button").allInnerTexts();
      t.assert.ok(
        overviewRows[0].includes("整理季度客户名单") || overviewRows[0].includes("销售周报"),
        "O1: problem rows (credits-paused goal & failing task) sorted first in overview",
      );
      t.assert.ok(
        overviewRows.slice(0, 2).some((row) => row.includes("整理季度客户名单") && row.includes("积分用完了，等你加")),
        "Overview keeps credits-paused goal (nextCheckAt: null) at top of Running with red reason",
      );
      t.assert.ok(overviewRows.at(-1).includes("给 Robin 打电话"), "O3: one-time reminder sorted last in overview");
      await saveProof(t, page, "09-after-overview.png", "改后：自动任务总览（积分停下目标与出错任务红字置顶、一次性提醒排最后、底部系统任务）");

      // Expand "没在运行 N" (O4)
      await page.getByRole("button", { name: /没在运行/ }).click();
      await page.getByText("每月核对报销明细").waitFor();
      await saveProof(t, page, "10-after-overview-stopped.png", "改后：自动任务总览展开「没在运行」分组");

      // Open one-time reminder card over overview (O3)
      await page.getByRole("button", { name: /给 Robin 打电话/ }).click();
      await page.waitForURL((u) => u.pathname === "/reminders" && u.searchParams.get("task") === ws.onceTask.id);
      await page.getByRole("dialog").getByRole("button", { name: "取消提醒" }).waitFor();
      await saveProof(t, page, "11-after-task-card.png", "改后：一次性提醒任务卡片（总览上方打开，支持取消提醒）");
      await page.keyboard.press("Escape");

      // Dark mode verification on /goals (untouched seed state)
      await page.goto(`${web.url}/goals`);
      await page.getByRole("heading", { name: "目标", level: 1 }).waitFor();
      await page.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 30_000 });
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await assertNoOverflow(t, page, "desktop-dark");
      await saveProof(t, page, "12-after-dark.png", "改后：深色模式下的「目标」页面");
      await page.evaluate(() => document.documentElement.classList.remove("dark"));

      // 390px mobile browser verification (untouched seed state)
      const mobilePage = await t.page(ws.ada, { locale: "zh", viewport: MOBILE, touch: true, timezoneId: "Asia/Shanghai" });
      await markStarterRewardsSeen(mobilePage);
      await mobilePage.goto(`${web.url}/goals`);
      await mobilePage.getByRole("heading", { name: "目标", level: 1 }).waitFor({ timeout: 60_000 });
      await mobilePage.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 30_000 });
      await assertNoOverflow(t, mobilePage, "mobile-390");
      await saveProof(t, mobilePage, "13-after-mobile-390.png", "改后：390px 手机浏览器下的「目标」页面");

      // ---- 3. Interactive mutation & redirect verifications ----

      // Refreshing /goals?task=<eventId> shows EventTaskModal cleanly without flashing "Not found"
      await page.goto(`${web.url}/goals?task=${ws.eventTaskId}`);
      await page.getByRole("dialog").getByRole("heading", { name: "大额订单提醒" }).waitFor({ timeout: 30_000 });
      await page.reload();
      await page.getByRole("dialog").getByRole("heading", { name: "大额订单提醒" }).waitFor({ timeout: 60_000 });
      t.assert.equal(await page.getByText("找不到这个自动任务").count(), 0, "Event task refresh does not show Not found");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Duplicate recurring task from modal ··· menu -> new independent task with 0 runs, original unchanged
      await page.locator(`button[data-goal-row-key="schedule:${ws.dailyTask.id}"]`).click();
      await page.waitForURL((u) => u.searchParams.get("task") === ws.dailyTask.id);
      await page.getByRole("dialog").getByRole("button", { name: "更多" }).click();
      await page.getByRole("menuitem", { name: "复制" }).click();
      const dupDialog = page.getByRole("dialog").filter({ hasText: "复制自动任务" }).last();
      await dupDialog.waitFor({ timeout: 15_000 });
      const titleInput = dupDialog.locator("input").first();
      t.assert.equal(await titleInput.inputValue(), "行业新闻摘要（副本）", "Duplicate prefills copy title matching legacy form");
      await dupDialog.getByRole("button", { name: "创建任务" }).click();
      await dupDialog.waitFor({ state: "detached", timeout: 30_000 });
      await page.keyboard.press("Escape"); // close original task modal
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Verify duplicated task exists in Mine active list with 0 run history, while original still has its 2 runs
      const copiedRow = page.getByRole("button", { name: /行业新闻摘要（副本）/ });
      await copiedRow.waitFor({ timeout: 30_000 });
      t.assert.ok((await copiedRow.innerText()).includes("每天 09:00"), "Duplicated task preserves schedule");
      await copiedRow.click();
      const copiedDialog = page.getByRole("dialog");
      await copiedDialog.getByRole("heading", { name: "行业新闻摘要（副本）" }).waitFor({ timeout: 15_000 });
      await copiedDialog.getByText("还没运行").waitFor({ timeout: 15_000 });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      await page.locator(`button[data-goal-row-key="schedule:${ws.dailyTask.id}"]`).click();
      await page.getByRole("dialog").getByText("今日精选 3 条行业新闻").waitFor({ timeout: 15_000 });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Mark an active finite goal complete via real PATCH { action: "complete" }, reload to confirm server persistence,
      // then reopen it back to Active via real PATCH { action: "reopen" }.
      await page.getByRole("checkbox", { name: "标为完成：跟进 4 封没回的报价" }).click();
      await page.locator("[data-sonner-toast]").filter({ hasText: "已完成，不再自动执行" }).first().waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /已完成 3/ }).click();
      await page.getByRole("checkbox", { name: "放回进行中：跟进 4 封没回的报价" }).waitFor({ timeout: 30_000 });
      await page.reload();
      await page.getByRole("heading", { name: "目标", level: 1 }).waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /已完成 3/ }).click();
      await page.getByRole("checkbox", { name: "放回进行中：跟进 4 封没回的报价" }).waitFor({ timeout: 30_000 });
      await page.getByRole("checkbox", { name: "放回进行中：跟进 4 封没回的报价" }).click();
      await page.locator("[data-sonner-toast]").filter({ hasText: "已放回进行中" }).first().waitFor({ timeout: 30_000 });
      await page.getByRole("checkbox", { name: "标为完成：跟进 4 封没回的报价" }).waitFor({ timeout: 30_000 });

      // Credits-exhausted goal -> mark complete -> reload stays in Completed -> reopen opens credit cap dialog (goal_cap_too_low)
      // -> raise cap to 200 -> single PATCH { action: "reopen", capCredits: 200 } returns goal to In progress
      await page.getByRole("checkbox", { name: "标为完成：整理季度客户名单" }).click();
      await page.getByRole("checkbox", { name: "放回进行中：整理季度客户名单" }).waitFor({ timeout: 30_000 });
      await page.reload();
      await page.getByRole("heading", { name: "目标", level: 1 }).waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /已完成 3/ }).click();
      await page.getByRole("checkbox", { name: "放回进行中：整理季度客户名单" }).waitFor({ timeout: 30_000 });
      await page.getByRole("checkbox", { name: "放回进行中：整理季度客户名单" }).click();
      await page.locator("[data-sonner-toast]").filter({ hasText: "积分已用到上限" }).first().waitFor({ timeout: 30_000 });
      const capDialog = page.getByRole("dialog");
      await capDialog.getByRole("heading", { name: "积分上限" }).waitFor({ timeout: 15_000 });
      const capInput = capDialog.locator("input").first();
      await capInput.fill("200");
      await saveProof(t, page, "14-after-reopen-cap-dialog.png", "改后：积分到上限的已完成目标放回时弹出积分上限对话框并一步提高上限放回");
      await capDialog.getByRole("button", { name: "保存" }).click();
      await capDialog.waitFor({ state: "detached", timeout: 15_000 });
      await page.getByRole("checkbox", { name: "标为完成：整理季度客户名单" }).waitFor({ timeout: 30_000 });

      // E4: Check checkbox on recurring task -> immediate Completed + 6s Undo toast -> click Undo restores it
      const dailyCheckbox = page.getByRole("checkbox", { name: "标为完成：行业新闻摘要", exact: true });
      await dailyCheckbox.click();
      const completedToast = page.locator("[data-sonner-toast]").filter({ hasText: "已完成，不再自动执行" }).first();
      await completedToast.waitFor({ timeout: 30_000 });
      await completedToast.getByRole("button", { name: "撤销" }).click();
      await page.getByRole("checkbox", { name: "标为完成：行业新闻摘要", exact: true }).waitFor({ timeout: 30_000 });

      // E6: Legacy /reminders/{id}?tab=runs&run={runId} redirects to /goals?task={id}&run={runId}
      const targetRunId = ws.weeklyTask.runIds[1];
      await page.goto(`${web.url}/reminders/${ws.weeklyTask.id}?tab=runs&run=${targetRunId}`);
      await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("task") === ws.weeklyTask.id && u.searchParams.get("run") === targetRunId);
      await page.getByRole("dialog").getByRole("paragraph").filter({ hasText: "上周新增 12 个商机" }).waitFor();

      // E6: Legacy one-time reminder link redirects to /reminders?task={id}
      await page.goto(`${web.url}/reminders/${ws.onceTask.id}`);
      await page.waitForURL((u) => u.pathname === "/reminders" && u.searchParams.get("task") === ws.onceTask.id);
      await page.getByRole("dialog").getByRole("heading", { name: "给 Robin 打电话" }).waitFor();

      // E26: Unauthorized colleague sees "Not found" for private goal & private reminder
      const bobPage = await t.page(ws.bob, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await bobPage.goto(`${web.url}/goals?goal=${ws.privateGoalId}`);
      await bobPage.getByRole("dialog").getByText("找不到这个目标").waitFor({ timeout: 60_000 });
      await bobPage.goto(`${web.url}/reminders/${ws.weeklyTask.id}`);
      await bobPage.getByText("找不到这个自动任务").waitFor({ timeout: 60_000 });

      t.assert.deepEqual(page.errors, [], "No console or 5xx errors on desktop page");
      t.assert.deepEqual(mobilePage.errors, [], "No console or 5xx errors on mobile page");
      t.assert.deepEqual(bobPage.errors, [], "No console or 5xx errors on colleague page");

      if (PROOF_DIR && page.video()) {
        const videoPath = await page.video().path().catch(() => null);
        if (videoPath) {
          await page.close();
          await copyFile(videoPath, join(PROOF_DIR, "walkthrough.webm")).catch(() => undefined);
        }
      }
    } finally {
      await web.stop();
    }
  },
  { timeout: 360_000 },
);

test(
  "unified-goals fixes: double-click checkbox guard, 3 credit-pause states, missing run notice, and ended overview goals",
  async (t) => {
    const ada = await t.user("陈明");
    const team = await t.team(ada, "星辰团队");
    const bob = await t.member(ada, team, "许宁");

    const memberIdOf = async (user) =>
      (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
    const members = new Map([
      [ada, await memberIdOf(ada)],
      [bob, await memberIdOf(bob)],
    ]);

    let seq = 0;
    async function seedGoal(
      user,
      { title, status = "active", board, next = null, cap = 500, spent = 0, visibility = "personal", createdHoursAgo = 10 },
    ) {
      const chatId = randomUUID();
      const id = randomUUID();
      const conv = randomUUID();
      await t.query(
        'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
        [chatId, team.id, "web", `web:${members.get(user)}:${conv}`, "p2p", members.get(user)],
      );
      await t.query(
        `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
          kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'once',date_trunc('minute',now()),'conversation','Asia/Shanghai',now()-$12*interval '1 hour',now()-$13*interval '1 minute')`,
        [id, team.id, user.userId, chatId, title, board.doneWhen ?? title, cap * CREDIT, JSON.stringify({ log: [], ...board }), status, next, visibility, createdHoursAgo, ++seq],
      );
      if (spent > 0) {
        const turn = randomUUID();
        await t.query(
          `INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd") VALUES
           ($1,$2,$3,'user','[]',NULL,$1,NULL), ('eve-'||$1,$2,$3,'user','[]',NULL,'eve-'||$1,NULL), ($4,$2,$3,'assistant','[]','done','eve-'||$1,$5)`,
          [turn, team.id, chatId, randomUUID(), spent * CREDIT],
        );
        await t.query(
          'INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","messageId") VALUES ($1,$2,now(),$3)',
          [randomUUID(), id, turn],
        );
      }
      return id;
    }

    // 1) Goals for double-click checkbox guard (two adjacent active goals + two completed goals)
    const activeA = await seedGoal(ada, {
      title: "双击验证目标 A",
      createdHoursAgo: 1,
      next: hoursFromNow(4),
      board: { doneWhen: "完成 A", plan: [{ step: "第一步", done: false }], progress: "准备执行 A" },
    });
    const activeB = await seedGoal(ada, {
      title: "双击验证目标 B",
      createdHoursAgo: 2,
      next: hoursFromNow(6),
      board: { doneWhen: "完成 B", plan: [{ step: "第一步", done: false }], progress: "准备执行 B" },
    });
    await seedGoal(ada, {
      title: "已完成验证目标 C",
      status: "completed",
      createdHoursAgo: 40,
      board: { doneWhen: "完成 C", plan: [{ step: "已完成", done: true }], progress: null, result: "已完成交付" },
    });
    await seedGoal(ada, {
      title: "已停止验证目标 D",
      status: "cancelled",
      createdHoursAgo: 42,
      board: { doneWhen: "完成 D", plan: [{ step: "第一步", done: false }], progress: null },
    });
    await seedGoal(ada, {
      title: "负责人标完成目标 E",
      status: "paused",
      createdHoursAgo: 38,
      board: { doneWhen: "完成 E", pausedFor: "owner", plan: [{ step: "已完成", done: true }], progress: null },
    });

    // 2) Goals for the 3 credit-pause states:
    //    - Own cap reached (spent 120 >= cap 100)
    //    - Team-credits paused (spent 20 < cap 500, org-visible so Bob can also inspect it as non-owner)
    const ownCapGoalId = await seedGoal(ada, {
      title: "整理季度客户名单",
      status: "paused",
      cap: 100,
      spent: 120,
      createdHoursAgo: 5,
      board: {
        doneWhen: "整理 50 位客户",
        pausedFor: "credits",
        plan: [{ step: "导出客户", done: true }, { step: "补齐邮箱", done: false }],
        progress: "已整理 28 / 50 位",
      },
    });
    const teamCreditsGoalId = await seedGoal(ada, {
      title: "跟进潜在合作线索",
      status: "paused",
      cap: 500,
      spent: 20,
      visibility: "org",
      createdHoursAgo: 6,
      board: {
        doneWhen: "完成全部合作跟进",
        pausedFor: "credits",
        plan: [{ step: "筛选名单", done: true }, { step: "发送首轮邮件", done: false }],
        progress: "已联系 3 / 10 家",
      },
    });

    // 3) Recurring task with 1 existing run for missing `?run=` notice
    const taskId = randomUUID();
    const existingRunId = randomUUID();
    const taskChatId = randomUUID();
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,\'web\',$3,\'p2p\',$4)',
      [taskChatId, team.id, `web:${members.get(ada)}:task-${taskId}`, members.get(ada)],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"minuteOfDay","weekdays","timeZone",status,"nextRunAt",visibility,"contextMode","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,'销售周报','每周一汇总商机。','weekly',540,'{1}','Asia/Shanghai','active',$5,'personal','task',now()-interval '3 hours',now())`,
      [taskId, team.id, ada.userId, taskChatId, hoursFromNow(24)],
    );
    const runMsgId = randomUUID();
    await t.query(
      `INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","finishedAt") VALUES
       ($1,$2,$3,'user','[]',NULL,$1,NULL), ($4,$2,$3,'assistant',$5,'done',$1,now())`,
      [
        runMsgId,
        team.id,
        taskChatId,
        randomUUID(),
        JSON.stringify([{ type: "tool-post_message", toolCallId: existingRunId, state: "output-available", input: { message: "上周新增 12 个商机，成交 3 笔。" }, output: { ok: true } }]),
      ],
    );
    await t.query(
      `INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","executedAt",status,trigger,"messageId")
       VALUES ($1,$2,$3,$3,'completed','schedule',$4)`,
      [existingRunId, taskId, hoursFromNow(-24), runMsgId],
    );

    // Paused recurring task to confirm ordinary tasks keep "已暂停" in Overview alongside owner-completed goals ("目标已完成" / "已完成").
    const pausedTaskId = randomUUID();
    const pausedTaskChatId = randomUUID();
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,\'web\',$3,\'p2p\',$4)',
      [pausedTaskChatId, team.id, `web:${members.get(ada)}:task-${pausedTaskId}`, members.get(ada)],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"minuteOfDay","weekdays","timeZone",status,"nextRunAt",visibility,"contextMode","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,'每月核对报销明细','每月整理报销单据。','weekly',1080,'{5}','Asia/Shanghai','paused',NULL,'personal','task',now()-interval '20 hours',now())`,
      [pausedTaskId, team.id, ada.userId, pausedTaskChatId],
    );

    const web = await t.stack.startWeb("unified-goals-fixes", { WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_BILLING: "1" });
    try {
      for (const route of ["/goals", "/reminders", `/api/orgs/${team.id}/goals`, `/api/orgs/${team.id}/billing?view=balance`]) {
        await fetch(`${web.url}${route}`).catch(() => undefined);
      }

      const markStarterRewardsSeen = async (p) => {
        await p.addInitScript((orgId) => {
          window.localStorage.setItem(`waka:starter-rewards-seen:${orgId}`, JSON.stringify(["signup", "slack", "chat_app", "team"]));
        }, team.id);
      };

      const page = await t.page(ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await markStarterRewardsSeen(page);

      // Ensure starter credit grant has fired, then deplete org balance to 0 for State 1 & State 2 checks.
      const balanceDone = page.waitForResponse((res) => res.url().includes(`/api/orgs/${team.id}/billing?view=balance`));
      await page.goto(`${web.url}/goals`);
      await Promise.all([
        balanceDone,
        page.getByRole("button", { name: /整理季度客户名单/ }).waitFor({ timeout: 120_000 }),
      ]);
      await t.query('UPDATE credit_grant SET "remainingMicros" = 0 WHERE "organizationId" = $1', [team.id]);
      await page.reload();
      await page.getByRole("button", { name: /整理季度客户名单/ }).waitFor({ timeout: 60_000 });

      // ---- Req #2 State 1 (own cap) & State 2 (team depleted) on List & Modal ----
      const ownCapRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="goal:${ownCapGoalId}"]`) });
      const teamCreditsRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="goal:${teamCreditsGoalId}"]`) });
      await ownCapRow.getByText("积分用完了，等你加").waitFor({ timeout: 30_000 });
      await teamCreditsRow.getByText("团队缺积分，补上后才会继续运行").waitFor({ timeout: 30_000 });
      // Admin clicking team-depleted link goes to /billing
      t.assert.equal(await teamCreditsRow.getByRole("link", { name: "团队缺积分，补上后才会继续运行" }).getAttribute("href"), "/billing");
      await saveProof(t, page, "01-credits-own-cap-list.png", "状态 1（列表）：目标自身积分上限已到，保持「积分用完了，等你加」", { dir: FIXES_PROOF_DIR });
      await saveProof(t, page, "03-credits-team-depleted-list.png", "状态 2（列表）：团队仍缺积分，显示「团队缺积分，补上后才会继续运行」", { dir: FIXES_PROOF_DIR });

      // State 1 Modal
      await page.locator(`button[data-goal-row-key="goal:${ownCapGoalId}"]`).click();
      await page.getByRole("dialog").getByRole("link", { name: "积分用完了，等你加" }).waitFor({ timeout: 30_000 });
      await saveProof(t, page, "02-credits-own-cap-modal.png", "状态 1（弹层）：目标自身积分上限已到，显示「积分用完了，等你加」", { dir: FIXES_PROOF_DIR });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // State 2 Modal
      await page.locator(`button[data-goal-row-key="goal:${teamCreditsGoalId}"]`).click();
      const depletedBanner = page.getByRole("dialog").getByRole("link", { name: "团队缺积分，补上后才会继续运行" });
      await depletedBanner.waitFor({ timeout: 30_000 });
      t.assert.equal(await depletedBanner.getAttribute("href"), "/billing");
      await saveProof(t, page, "04-credits-team-depleted-modal.png", "状态 2（弹层）：团队缺积分时管理员点击前往 /billing", { dir: FIXES_PROOF_DIR });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Overview while team balance is 0: active goal (state: active, pausedFor: null) shows "团队缺积分，补上后才会继续运行",
      // while ordinary recurring task and ended/stopped goals stay unchanged.
      await page.goto(`${web.url}/reminders`);
      await page.getByRole("heading", { name: "自动任务", level: 1 }).waitFor({ timeout: 30_000 });
      const activeDepletedOverviewRow = page.getByRole("button", { name: /双击验证目标 A/ });
      const weeklyDepletedOverviewRow = page.getByRole("button", { name: /销售周报/ });
      await activeDepletedOverviewRow.waitFor({ timeout: 30_000 });
      await weeklyDepletedOverviewRow.waitFor({ timeout: 30_000 });
      await activeDepletedOverviewRow.getByText("团队缺积分，补上后才会继续运行").waitFor({ timeout: 30_000 });
      t.assert.ok(
        (await weeklyDepletedOverviewRow.innerText()).includes("上周新增 12 个商机"),
        "Ordinary recurring task result text is unchanged when team credits are 0",
      );
      await page.getByText("正在读取团队数据").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
      await saveProof(t, page, "01-overview-active-team-credits-depleted.png", "总览：团队积分为 0 时，运行中的目标提示「团队缺积分，补上后才会继续运行」，普通自动任务保持不变", { dir: FIXES_PROOF_DIR });
      await page.goto(`${web.url}/goals`);
      await page.getByRole("button", { name: /整理季度客户名单/ }).waitFor({ timeout: 60_000 });

      // ---- Req #2 State 3: Top up team balance -> "团队积分已补上，点这里继续" ----
      await t.query(
        `INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
         VALUES ($1, $2, 'manual', 50000000, 50000000)`,
        [randomUUID(), team.id],
      );
      await page.reload();
      await page.getByRole("button", { name: /跟进潜在合作线索/ }).waitFor({ timeout: 60_000 });

      await ownCapRow.getByText("积分用完了，等你加").waitFor({ timeout: 30_000 });
      const readyListBtn = teamCreditsRow.getByRole("button", { name: "团队积分已补上，点这里继续" });
      await readyListBtn.waitFor({ timeout: 30_000 });
      await saveProof(t, page, "05-credits-team-ready-list.png", "状态 3（列表）：团队积分已补上，点击提示打开目标弹层", { dir: FIXES_PROOF_DIR });

      // Colleague (non-owner) sees muted gray non-interactive text in Team list & Modal (cannot click to resume)
      const bobPage = await t.page(bob, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await markStarterRewardsSeen(bobPage);
      await bobPage.goto(`${web.url}/goals?tab=team`);
      await bobPage.getByRole("button", { name: /跟进潜在合作线索/ }).waitFor({ timeout: 60_000 });
      const bobTeamRow = bobPage.locator("li", { has: bobPage.locator(`button[data-goal-row-key="goal:${teamCreditsGoalId}"]`) });
      await bobTeamRow.getByText("团队积分已补上，等陈明继续").waitFor({ timeout: 30_000 });
      t.assert.equal(await bobTeamRow.getByRole("button", { name: /团队积分已补上/ }).count(), 0, "Colleague list hint is non-interactive");
      await bobPage.locator(`button[data-goal-row-key="goal:${teamCreditsGoalId}"]`).click();
      await bobPage.getByRole("dialog").getByText("团队积分已补上，等陈明继续").first().waitFor({ timeout: 30_000 });
      t.assert.equal(await bobPage.getByRole("dialog").getByRole("button", { name: /团队积分已补上/ }).count(), 0, "Colleague modal hint cannot click to resume");
      await saveProof(t, bobPage, "07-credits-team-ready-colleague-modal.png", "状态 3（非负责人弹层）：灰色说明，不能点击恢复", { dir: FIXES_PROOF_DIR });
      await bobPage.close();

      // Owner clicks ready hint on List -> opens Goal Modal -> clicks ready banner -> PATCH { action: "resume" } -> banner disappears
      await readyListBtn.click();
      await page.waitForURL((u) => u.searchParams.get("goal") === teamCreditsGoalId);
      const resumeBanner = page.getByRole("dialog").getByRole("button", { name: "团队积分已补上，点这里继续" });
      await resumeBanner.waitFor({ timeout: 30_000 });
      t.assert.equal(
        await page.getByRole("dialog").getByText("团队积分已补上，点这里继续").count(),
        1,
        "team_credits_ready appears only in the clickable banner and not duplicated in Activity",
      );
      await saveProof(t, page, "06-credits-team-ready-modal.png", "状态 3（负责人弹层）：点击「团队积分已补上，点这里继续」恢复运行", { dir: FIXES_PROOF_DIR });
      const resumeRequests = [];
      const trackResume = (req) => {
        if (req.method() === "PATCH" && req.url().includes(`/goals/${teamCreditsGoalId}`)) {
          resumeRequests.push(req.postDataJSON());
        }
      };
      page.on("request", trackResume);
      await resumeBanner.click();
      await resumeBanner.waitFor({ state: "detached", timeout: 30_000 });
      page.off("request", trackResume);
      t.assert.equal(resumeRequests.length, 1, "Resume banner fires exactly one PATCH");
      t.assert.deepEqual(resumeRequests[0], { action: "resume" }, "Resume banner sends { action: 'resume' }");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // ---- Req #3: Missing ?run= notice (shown for nonexistent run, hidden for existing run) ----
      await page.goto(`${web.url}/reminders/${taskId}?run=nonexistent-run-999`);
      await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("task") === taskId && u.searchParams.get("run") === "nonexistent-run-999");
      const taskDialog = page.getByRole("dialog");
      await taskDialog.getByText("找不到这次运行，下面是现有的记录").waitFor({ timeout: 30_000 });
      await taskDialog.getByText("上周新增 12 个商机").waitFor({ timeout: 30_000 });
      await saveProof(t, page, "08-missing-run-notice-modal.png", "运行编号不存在时，在现有运行记录上方显示提示", { dir: FIXES_PROOF_DIR });

      // Existing run ID does NOT show the missing-run notice
      await page.goto(`${web.url}/goals?task=${taskId}&run=${existingRunId}`);
      await page.getByRole("dialog").getByText("上周新增 12 个商机").first().waitFor({ timeout: 30_000 });
      t.assert.equal(await page.getByRole("dialog").getByText("找不到这次运行，下面是现有的记录").count(), 0, "Existing run hides missing-run notice");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // ---- Req #4: Ended/stopped/owner-completed goals without progress in Automations Overview ----
      await page.goto(`${web.url}/reminders`);
      await page.getByRole("heading", { name: "自动任务", level: 1 }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /没在运行/ }).click();
      const doneOverviewRow = page.getByRole("button", { name: /已完成验证目标 C/ });
      const stoppedOverviewRow = page.getByRole("button", { name: /已停止验证目标 D/ });
      const ownerCompletedOverviewRow = page.getByRole("button", { name: /负责人标完成目标 E/ });
      const pausedTaskOverviewRow = page.getByRole("button", { name: /每月核对报销明细/ });
      await doneOverviewRow.waitFor({ timeout: 30_000 });
      await stoppedOverviewRow.waitFor({ timeout: 30_000 });
      await ownerCompletedOverviewRow.waitFor({ timeout: 30_000 });
      await pausedTaskOverviewRow.waitFor({ timeout: 30_000 });
      const doneRowText = await doneOverviewRow.innerText();
      const stoppedRowText = await stoppedOverviewRow.innerText();
      const ownerCompletedRowText = await ownerCompletedOverviewRow.innerText();
      const pausedTaskRowText = await pausedTaskOverviewRow.innerText();
      t.assert.ok(doneRowText.includes("已完成") && !doneRowText.includes("进行中"), `Done overview row should say 已完成, got: ${doneRowText}`);
      t.assert.ok(stoppedRowText.includes("已停止") && !stoppedRowText.includes("进行中"), `Stopped overview row should say 已停止, got: ${stoppedRowText}`);
      t.assert.ok(
        ownerCompletedRowText.includes("目标已完成") && ownerCompletedRowText.includes("已完成") && !ownerCompletedRowText.includes("已暂停"),
        `Owner-completed goal overview row should say 目标已完成 / 已完成, got: ${ownerCompletedRowText}`,
      );
      t.assert.ok(pausedTaskRowText.includes("已暂停"), `Ordinary paused task should keep 已暂停, got: ${pausedTaskRowText}`);
      await page.getByText("正在读取团队数据").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
      await saveProof(t, page, "01-overview-owner-completed-goal.png", "总览：负责人标为完成的目标显示「目标已完成 / 已完成」，普通暂停任务保持「已暂停」", { dir: FIXES_PROOF_DIR });

      // ---- Req #1: Real browser double-click checkbox guard with exact PATCH counting ----
      await page.goto(`${web.url}/goals`);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 A" }).waitFor({ timeout: 30_000 });
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 B" }).waitFor({ timeout: 30_000 });

      const goalPatches = [];
      const trackGoalPatch = (req) => {
        if (req.method() === "PATCH" && /\/api\/orgs\/[^/]+\/goals\/[^/]+$/.test(req.url())) {
          goalPatches.push({ url: req.url(), body: req.postDataJSON() });
        }
      };
      page.on("request", trackGoalPatch);

      // 1a. Double-click active checkbox A -> only 1 PATCH (A completed, B stays active)
      goalPatches.length = 0;
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 A" }).dblclick();
      await page.waitForTimeout(700);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 B" }).waitFor({ timeout: 15_000 });
      t.assert.equal(goalPatches.length, 1, `Active double-click must send exactly 1 PATCH, saw ${goalPatches.length}`);
      t.assert.ok(goalPatches[0].url.endsWith(`/goals/${activeA}`), "Active double-click only completes row A");

      // 1b. Double-click completed checkbox A -> only 1 PATCH (A reopened, C stays completed)
      await page.getByRole("button", { name: /^已完成 \d+$/ }).click();
      await page.getByRole("checkbox", { name: "放回进行中：双击验证目标 A" }).waitFor({ timeout: 15_000 });
      await page.getByRole("checkbox", { name: "放回进行中：已完成验证目标 C" }).waitFor({ timeout: 15_000 });
      goalPatches.length = 0;
      await page.getByRole("checkbox", { name: "放回进行中：双击验证目标 A" }).dblclick();
      await page.waitForTimeout(700);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 A" }).waitFor({ timeout: 15_000 });
      await page.getByRole("checkbox", { name: "放回进行中：已完成验证目标 C" }).waitFor({ timeout: 15_000 });
      t.assert.equal(goalPatches.length, 1, `Completed double-click must send exactly 1 PATCH, saw ${goalPatches.length}`);
      t.assert.ok(goalPatches[0].url.endsWith(`/goals/${activeA}`), "Completed double-click only reopens row A");

      // 1c. Normal sequential single clicks (~1s apart) on A then B -> 2 PATCHes
      goalPatches.length = 0;
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 A" }).click();
      await page.waitForTimeout(1_000);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 B" }).click();
      await page.waitForTimeout(700);
      t.assert.equal(goalPatches.length, 2, `Sequential 1s clicks must send 2 PATCHes, saw ${goalPatches.length}`);
      t.assert.ok(goalPatches.some((p) => p.url.endsWith(`/goals/${activeA}`)) && goalPatches.some((p) => p.url.endsWith(`/goals/${activeB}`)));

      // 1d. Keyboard activation (Space) on completed checkbox B -> 1 PATCH
      goalPatches.length = 0;
      const checkboxBCompleted = page.getByRole("checkbox", { name: "放回进行中：双击验证目标 B" });
      await checkboxBCompleted.waitFor({ timeout: 15_000 });
      await checkboxBCompleted.focus();
      await page.keyboard.press("Space");
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 B" }).waitFor({ timeout: 15_000 });
      t.assert.equal(goalPatches.length, 1, "Keyboard Space activation toggles immediately");

      page.off("request", trackGoalPatch);
      t.assert.deepEqual(page.errors, [], "No console or 5xx errors in unified goals fixes verification");
    } finally {
      await web.stop();
    }
  },
  { timeout: 360_000 },
);

test(
  "unified-goals system-paused tasks: event failures, delivery_failed, and creator_left stay in Active / Running with actions and non-manager gray hints",
  async (t) => {
    const ada = await t.user("陈明");
    const team = await t.team(ada, "凌云团队");
    const bob = await t.member(ada, team, "许宁");
    const lin = await t.member(ada, team, "林悦");

    const memberIdOf = async (user) =>
      (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
    const members = new Map([
      [ada, await memberIdOf(ada)],
      [bob, await memberIdOf(bob)],
      [lin, await memberIdOf(lin)],
    ]);

    // 1) Real event automation paused after 3 consecutive failures (live DB columns, no mock needed)
    const createdEvent = await t.api(ada, `/api/orgs/${team.id}/event-triggers`, {
      method: "POST",
      body: {
        name: "订单系统",
        title: "大额订单提醒",
        instruction: "有大额订单时立即提醒我。",
        handlerType: "agent",
        deliveryChannel: "web",
      },
    });
    const eventFailId = createdEvent.handlerId;
    await t.query(
      `UPDATE event_handler SET status = 'paused', "consecutiveFailures" = 3, "lastError" = 'Webhook 返回 500 错误', "lastRunAt" = now() - interval '2 hours' WHERE id = $1`,
      [eventFailId],
    );

    async function seedPausedReminder(user, { title, instruction, visibility = "personal" }) {
      const id = randomUUID();
      const chatId = randomUUID();
      await t.query(
        'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,\'web\',$3,\'p2p\',$4)',
        [chatId, team.id, `web:${members.get(user)}:task-${id}`, members.get(user)],
      );
      await t.query(
        `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"minuteOfDay","weekdays","timeZone",status,"nextRunAt",visibility,"contextMode","createdAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,'weekly',540,'{1}','Asia/Shanghai','paused',NULL,$7,'task',now()-interval '5 hours',now())`,
        [id, team.id, user.userId, chatId, title, instruction, visibility],
      );
      return id;
    }

    const deliveryFailedId = await seedPausedReminder(ada, {
      title: "销售周报",
      instruction: "每周一早上 9 点汇总销售进展。",
      visibility: "org",
    });
    const creatorLeftId = await seedPausedReminder(bob, {
      title: "客户回访巡检",
      instruction: "每周一检查待回访客户名单。",
      visibility: "org",
    });
    await seedPausedReminder(ada, {
      title: "每月核对报销明细",
      instruction: "每月整理报销单据。",
      visibility: "personal",
    });

    const web = await t.stack.startWeb("unified-goals-syspause", { WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_BILLING: "1" });
    try {
      for (const route of ["/goals", "/reminders", `/api/orgs/${team.id}/reminders`, `/api/orgs/${team.id}/event-triggers`]) {
        await fetch(`${web.url}${route}`).catch(() => undefined);
      }

      const pausedForById = new Map([
        [deliveryFailedId, "delivery_failed"],
        [creatorLeftId, "creator_left"],
      ]);

      const attachPausedForShim = async (p) => {
        await p.addInitScript((orgId) => {
          window.localStorage.setItem(`waka:starter-rewards-seen:${orgId}`, JSON.stringify(["signup", "slack", "chat_app", "team"]));
        }, team.id);
        await p.route(`**/api/orgs/${team.id}/reminders**`, async (route) => {
          const req = route.request();
          if (req.method() === "PATCH") {
            const match = req.url().match(/\/reminders\/([^/?]+)/);
            if (match?.[1]) pausedForById.delete(match[1]);
            await route.continue();
            return;
          }
          if (req.method() !== "GET") {
            await route.continue();
            return;
          }
          const resp = await route.fetch();
          const body = await resp.json().catch(() => null);
          if (!body || typeof body !== "object") {
            await route.fulfill({ response: resp });
            return;
          }
          const inject = (row) => {
            if (row && typeof row === "object" && typeof row.id === "string" && pausedForById.has(row.id) && row.status === "paused") {
              return { ...row, pausedFor: pausedForById.get(row.id) };
            }
            return row;
          };
          const patched = Array.isArray(body.items)
            ? { ...body, items: body.items.map(inject) }
            : body.reminder
              ? { ...body, reminder: inject(body.reminder) }
              : body;
          await route.fulfill({ response: resp, json: patched });
        });
      };

      const page = await t.page(ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await attachPausedForShim(page);

      // 1) Mine list: event failures & delivery_failed stay in Active; user-paused stays in Completed
      await page.goto(`${web.url}/goals`);
      await page.getByRole("button", { name: /大额订单提醒/ }).waitFor({ timeout: 120_000 });
      await page.getByText("连续 3 次没跑成，已停下").waitFor({ timeout: 30_000 });
      await page.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /^已完成 1$/ }).waitFor({ timeout: 30_000 });
      await saveProof(t, page, "01-event-failures-list.png", "列表（监听失败停）：连续 3 次没跑成的监听任务留在进行中", { dir: SYSTEM_PAUSED_PROOF_DIR });
      await saveProof(t, page, "03-delivery-failed-list.png", "列表（送不到停）：结果一直送不到的定时任务留在进行中", { dir: SYSTEM_PAUSED_PROOF_DIR });

      // Event failures modal: banner + Resume & Mark complete + preserved lastError
      await page.locator(`button[data-goal-row-key="event:${eventFailId}"]`).click();
      const evtDialog = page.getByRole("dialog");
      await evtDialog.getByText("连续 3 次没跑成，已停下").waitFor({ timeout: 30_000 });
      await evtDialog.getByRole("button", { name: "继续" }).waitFor();
      await evtDialog.getByRole("button", { name: "标为完成" }).waitFor();
      await evtDialog.getByText("Webhook 返回 500 错误").waitFor();
      await saveProof(t, page, "02-event-failures-modal.png", "弹层（监听失败停）：展示原因、继续与标为完成按钮，并保留上次报错", { dir: SYSTEM_PAUSED_PROOF_DIR });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Delivery failed modal: banner + Resume & Mark complete
      await page.locator(`button[data-goal-row-key="schedule:${deliveryFailedId}"]`).click();
      const delivDialog = page.getByRole("dialog");
      await delivDialog.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      await delivDialog.getByRole("button", { name: "继续" }).waitFor();
      await delivDialog.getByRole("button", { name: "标为完成" }).waitFor();
      await saveProof(t, page, "04-delivery-failed-modal.png", "弹层（送不到停）：展示原因、继续与标为完成按钮", { dir: SYSTEM_PAUSED_PROOF_DIR });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // 2) Team list: creator_left stays in Active; admin non-creator sees ONLY Mark complete (no Resume)
      await page.getByRole("tab", { name: "团队" }).click();
      await page.getByRole("button", { name: /客户回访巡检/ }).waitFor({ timeout: 30_000 });
      await page.getByText("创建者已离开团队，已停下。还需要的话请新建一个").waitFor({ timeout: 30_000 });
      await saveProof(t, page, "05-creator-left-list.png", "列表（创建者离开）：创建者离开停下的任务留在进行中", { dir: SYSTEM_PAUSED_PROOF_DIR });

      await page.locator(`button[data-goal-row-key="schedule:${creatorLeftId}"]`).click();
      const leftDialog = page.getByRole("dialog");
      await leftDialog.getByText("创建者已离开团队，已停下。还需要的话请新建一个").waitFor({ timeout: 30_000 });
      await leftDialog.getByRole("button", { name: "标为完成" }).waitFor();
      t.assert.equal(await leftDialog.getByRole("button", { name: "继续" }).count(), 0, "Non-creator admin does not see Resume for creator_left");
      await saveProof(t, page, "06-creator-left-modal.png", "弹层（创建者离开）：非创建者管理员仅见「标为完成」，不显示「继续」", { dir: SYSTEM_PAUSED_PROOF_DIR });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Non-manager colleague (Lin) sees muted gray explanation and no actions
      const linPage = await t.page(lin, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await attachPausedForShim(linPage);
      await linPage.goto(`${web.url}/goals?tab=team`);
      await linPage.getByRole("button", { name: /销售周报/ }).waitFor({ timeout: 60_000 });
      await linPage.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      await linPage.locator(`button[data-goal-row-key="schedule:${deliveryFailedId}"]`).click();
      const linDialog = linPage.getByRole("dialog");
      await linDialog.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      t.assert.equal(await linDialog.getByRole("button", { name: "继续" }).count(), 0, "Non-manager cannot Resume");
      t.assert.equal(await linDialog.getByRole("button", { name: "标为完成" }).count(), 0, "Non-manager cannot Mark complete");
      await linPage.close();

      // 3) Automations Overview: all 3 system-paused tasks sit in Running with red reason; user-paused sits in Not running
      await page.goto(`${web.url}/reminders`);
      await page.getByRole("heading", { name: "自动任务", level: 1 }).waitFor({ timeout: 30_000 });
      await page.getByText("连续 3 次没跑成，已停下").waitFor({ timeout: 30_000 });
      await page.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      await page.getByText("创建者已离开团队，已停下。还需要的话请新建一个").waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /^没在运行 1$/ }).waitFor({ timeout: 30_000 });
      await page.getByText("正在读取团队数据").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
      await saveProof(t, page, "07-overview-system-paused-tasks.png", "总览：三类系统停任务均留在「在运行」并红字说明原因，用户暂停任务在「没在运行」", { dir: SYSTEM_PAUSED_PROOF_DIR });

      // 4) Action verification: Resume event failures -> PATCH { status: "active" }; Mark complete delivery_failed -> PATCH { status: "paused" }
      await page.goto(`${web.url}/goals`);
      await page.locator(`button[data-goal-row-key="event:${eventFailId}"]`).click();
      const eventPatchBodies = [];
      const trackEventPatch = (req) => {
        if (req.method() === "PATCH" && req.url().includes(`/handlers/${eventFailId}`)) {
          eventPatchBodies.push(req.postDataJSON());
        }
      };
      page.on("request", trackEventPatch);
      await page.getByRole("dialog").getByRole("button", { name: "继续" }).click();
      await page.getByRole("dialog").getByText("连续 3 次没跑成，已停下").waitFor({ state: "detached", timeout: 30_000 });
      page.off("request", trackEventPatch);
      t.assert.deepEqual(eventPatchBodies, [{ status: "active" }], "Resume sends { status: 'active' }");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      await page.locator(`button[data-goal-row-key="schedule:${deliveryFailedId}"]`).click();
      const reminderPatchBodies = [];
      const trackReminderPatch = (req) => {
        if (req.method() === "PATCH" && req.url().includes(`/reminders/${deliveryFailedId}`)) {
          reminderPatchBodies.push(req.postDataJSON());
        }
      };
      page.on("request", trackReminderPatch);
      await page.getByRole("dialog").getByRole("button", { name: "标为完成" }).click();
      await page.getByRole("dialog").getByText("结果一直送不到，已停下").waitFor({ state: "detached", timeout: 30_000 });
      page.off("request", trackReminderPatch);
      t.assert.deepEqual(reminderPatchBodies, [{ status: "paused" }], "Mark complete on system-paused reminder sends { status: 'paused' }");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.getByRole("button", { name: /^已完成 2$/ }).waitFor({ timeout: 30_000 });

      t.assert.deepEqual(page.errors, [], "No console or 5xx errors in system-paused tasks verification");
    } finally {
      await web.stop();
    }
  },
  { timeout: 360_000 },
);

test("unified tasks pause and resume a goal from main chat", async t => {
  const owner = await t.user("Ada");
  const team = await t.team(owner, "Paper Kite");
  const [{ id: member }] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, owner.userId]);
  const chat = randomUUID(), id = randomUUID();
  await t.query('INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
    [chat, team.id, "web", `web:${member}:goal-${id}`, "p2p", member]);
  await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",
    kind,"localStart","contextMode","timeZone","updatedAt",visibility) VALUES ($1,$2,$3,$4,$5,$5,100000,$6,'active',now()+interval '1 day','once',date_trunc('minute',now()),'conversation','UTC',now(),'personal')`,
    [id, team.id, owner.userId, chat, "Book five interviews", { log: [], plan: [{ step: "Invite customers", done: false }] }]);
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
  const web = await t.stack.startWeb("chat-goals", {
    ...env, NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url)),
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: join(env.WAKA_LOCAL_BLOB_DIR, "..", "chat-goals.log"),
    WAKA_MODEL: "local/goals", WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: "local-only",
    WAKA_FLAG_WEB_GOALS: "1", WAKA_FLAG_UNIFIED_GOALS: "1",
  }, { cleanEnv: true });
  try {
    const page = await t.page(owner, { viewport: DESKTOP });
    const row = page.locator(`button[data-goal-row-key="goal:${id}"]`);
    const active = page.locator("section[aria-labelledby='unified-goals-active-heading']").locator(row);
    await page.goto(web.url + "/goals");
    await active.waitFor({ timeout: 90000 });
    await t.screenshot(page, "before-pause", { caption: "The interview goal is in progress." });
    for (const action of ["pause", "resume"]) {
      await page.goto(web.url + "/chat");
      const input = page.getByRole("textbox", { name: "Message Waka" });
      await input.fill(`#e2e task-${action} Please ${action} the interview goal.`, { timeout: 90000 });
      await input.press("Enter");
      await page.getByText(`Goal ${action}d.`, { exact: true }).waitFor({ timeout: 90000 });
      await t.screenshot(page, action, { caption: `Main chat confirms the request to ${action} the goal.` });
      await page.goto(web.url + "/goals");
      if (action === "pause") {
        await page.getByRole("button", { name: /Completed 1/ }).click();
        await row.waitFor();
        t.assert.equal(await active.count(), 0);
      } else await active.waitFor();
      await t.screenshot(page, "after-" + action, { caption: action === "pause" ? "The paused goal appears in Completed." : "The goal is back in progress." });
    }
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web.stop();
  }
}, { timeout: 420_000 });

test(
  "unified-goals: the dialog estimates the checks left without history, on a low balance, and with work after approval",
  async (t) => {
    const ws = await seedUnifiedWorkspace(t);
    const board = { doneWhen: "所有人都回复了", plan: [{ step: "提醒最后三位客人", done: false }] };
    const active = { board, next: hoursFromNow(1) };
    const fresh = await ws.seedGoal(ws.ada, { ...active, title: "还没检查过的目标", cap: 1200 });
    const low = await ws.seedGoal(ws.ada, { ...active, title: "积分快用完的目标", cap: 1237, spent: 900 });
    const checked = await ws.seedGoal(ws.ada, { ...active, title: "确认周五到场人数", cap: 1237, spent: 322 });
    const endCheck = async (id) => {
      const [run] = await t.query(
        'SELECT r."chatId",o."messageId" FROM reminder r JOIN reminder_occurrence o ON r.id=o."reminderId" WHERE r.id=$1', [id],
      );
      await t.query(
        `INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","finishedAt") VALUES ($1,$2,$3,'assistant','[]','done',$4,now())`,
        [randomUUID(), ws.team.id, run.chatId, run.messageId],
      );
      return run;
    };
    await endCheck(low);
    const run = await endCheck(checked);

    const web = await t.stack.startWeb("unified-goals-estimate", { WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_BILLING: "1" });
    try {
      const page = await t.page(ws.ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      const note = "批准后继续执行也会消耗积分。";
      const none = "剩余积分可能不够下次检查";
      const estimate = async (id, text, usage, name) => {
        await page.goto(`${web.url}/goals?goal=${id}`);
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "更多操作" }).click({ timeout: 60_000 });
        const item = page.getByRole("menuitem", { name: /积分上限/ });
        await item.getByText(text, { exact: true }).waitFor();
        await item.getByText(usage, { exact: true }).waitFor();
        await assertNoOverflow(t, page, name);
        await saveProof(t, page, `${name}-menu.png`, `「更多」里的上限旁显示估算：${text}`);
        await item.click();
        const cap = page.getByRole("dialog").filter({ hasText: note });
        await cap.getByText(text).waitFor();
        await cap.getByRole("button", { name: "保存" }).waitFor();
        await assertNoOverflow(t, page, name);
        await saveProof(t, page, `${name}-cap.png`, `修改上限时显示估算和说明：${text}`);
      };
      await estimate(fresh, "剩下的大约还够检查 2 次", "0 / 1,200", "estimate-no-history");
      await estimate(low, none, "900 / 1,237", "estimate-low");
      await estimate(checked, "剩下的大约还够检查 1 次", "322 / 1,237", "estimate-checked");
      // Work after an approval bills to the same check, so the next one is expected to cost as much.
      await t.query(
        `INSERT INTO message (id,"organizationId","chatId",role,parts,status,"turnId","costMicrosUsd") VALUES ($1,$2,$3,'assistant','[]','done',$4,$5)`,
        [randomUUID(), ws.team.id, run.chatId, "eve-" + run.messageId, 329 * CREDIT],
      );
      await estimate(checked, none, "651 / 1,237", "estimate-after-approval");
      // The list changes the cap without opening the goal first.
      await page.goto(`${web.url}/goals`);
      const row = page.locator("li").filter({ hasText: "积分快用完的目标" });
      await row.getByRole("button", { name: "更多操作" }).click({ timeout: 60_000 });
      await page.getByRole("menuitem", { name: /积分上限/ }).click();
      const fromList = page.getByRole("dialog");
      await fromList.getByText(none).waitFor();
      await fromList.getByText(note, { exact: true }).waitFor();
      await page.setViewportSize(MOBILE);
      await estimate(checked, none, "651 / 1,237", "estimate-phone");
      t.assert.deepEqual(page.errors, []);
    } finally {
      await web.stop();
    }
  },
  { timeout: 360_000 },
);
