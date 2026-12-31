// Unified Goals page (behind WAKA_FLAG_UNIFIED_GOALS): one-time reminders in the list, origin source with private
// channel protection, header New goal button, System routines in Settings, removed Automations overview with legacy
// redirects, pre-launch one-time cutover (WAKA_UNIFIED_GOALS_SINCE), and unchanged flag-off behavior.
import { randomUUID } from "node:crypto";
import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { startFakeSlack } from "../fake-slack.mjs";
import { seedDocHtml, test } from "../harness.mjs";

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const CREDIT = 2_500;
const PROOF_DIR = process.env.WAKA_PROOF_DIR || "";
const BEFORE_PROOF_DIR = process.env.WAKA_BEFORE_PROOF_DIR || "";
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

function shanghaiWallAndUtc(daysAhead, hour, minute = 0) {
  const shanghai = new Date(Date.now() + 8 * 3_600_000 + daysAhead * 86_400_000);
  const y = shanghai.getUTCFullYear();
  const m = String(shanghai.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shanghai.getUTCDate()).padStart(2, "0");
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return {
    // `localStart` stores wall-clock fields as UTC (see `localToColumn` in packages/db/src/reminder-schedule.ts).
    localStart: `${y}-${m}-${d}T${hh}:${mm}:00Z`,
    utcIso: new Date(Date.UTC(y, shanghai.getUTCMonth(), shanghai.getUTCDate(), hour - 8, minute, 0)).toISOString(),
  };
}

async function seedUnifiedWorkspace(t) {
  const ada = await t.user("陈明");
  const team = await t.team(ada, "北极星团队");
  // Give the team starter credits so WAKA_BILLING=1 allows creating a new goal with the fake model.
  await t.query(
    `INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
     VALUES ($1, $2, 'starter', 10000000, 10000000)`,
    [randomUUID(), team.id],
  );
  const bob = await t.member(ada, team, "许宁");
  const lin = await t.member(ada, team, "林悦");

  const memberIdOf = async (user) =>
    (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const members = new Map([
    [ada, await memberIdOf(ada)],
    [bob, await memberIdOf(bob)],
    [lin, await memberIdOf(lin)],
  ]);

  // Fake Slack workspace for origin source verification:
  // - CSALES ("销售"): public channel visible to Ada and Bob
  // - CSECRET ("绝密客户"): private channel visible ONLY to Ada (never leaked to Bob)
  const slackTeamId = "TUNIFIED" + randomUUID().slice(0, 8).toUpperCase();
  const slackChannels = {
    CSALES: { name: "销售" },
    CSECRET: { name: "绝密客户", people: [ada.email] },
  };
  const fakeSlack = await startFakeSlack({
    teamId: slackTeamId,
    handleRequest: async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const fields = new URLSearchParams(body);
      const channel = fields.get("channel");
      const email = fields.get("email");
      const room = slackChannels[channel];
      const answers = {
        "conversations.info": room && {
          channel: { id: channel, name: room.name, is_channel: true, is_private: Boolean(room.people), is_shared: false, is_member: true },
        },
        "conversations.members": room && {
          members: ["UBOT", ...(room.people ?? []).map((e) => "U:" + e)],
        },
        "users.lookupByEmail": {
          user: { id: "U:" + email, team_id: slackTeamId, is_restricted: false, profile: { email } },
        },
        "conversations.list": { channels: [] },
        "chat.getPermalink": {
          permalink: `https://northstar.slack.com/archives/${channel}/p${fields.get("message_ts")?.replace(".", "")}`,
        },
      };
      const data = answers[req.url.split("/").at(-1)];
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: Boolean(data), ...data }));
    },
  });

  const doc = await seedDocHtml(t, team.id, ada.userId, "访谈安排", "<h1>访谈安排</h1><p>已约好 4 场客户访谈。</p>");

  let seq = 0;
  let slackThread = 0;
  async function seedGoal(
    user,
    { title, channel = null, status = "active", board, next = null, cap = 500, spent = 0, visibility = "personal", createdHoursAgo = 12, participants = [] },
  ) {
    const chatId = randomUUID();
    const id = randomUUID();
    const conv = randomUUID();
    const isSlack = Boolean(channel);
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [
        chatId,
        team.id,
        isSlack ? "slack" : "web",
        isSlack ? `${channel}:1700000000.${String(++slackThread).padStart(6, "0")}` : `web:${members.get(user)}:${conv}`,
        isSlack && !channel.startsWith("D") ? "group" : "p2p",
        members.get(user),
      ],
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

  async function seedReminder(
    user,
    { title, instruction, kind, platform = "web", minuteOfDay = 540, weekdays = [1], localStart = null, nextRunAt = null, status = "active", visibility = "personal", nextHours = 24, updatedAt = null, runs = [] },
  ) {
    const id = randomUUID();
    const isOnce = kind === "once";
    const resolvedLocalStart = isOnce ? (localStart ?? "2027-01-02 15:00:00") : null;
    const resolvedNextRunAt = status === "active" ? (nextRunAt ?? hoursFromNow(nextHours)) : null;
    const chatId = randomUUID();
    const channelId = platform === "web" ? `web:${members.get(user)}:task-${id}` : `${platform}:15550001111:${members.get(user)}`;
    const threadRootId = platform === "web" ? members.get(user) : "";
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,\'p2p\',$5)',
      [chatId, team.id, platform, channelId, threadRootId],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"localStart","minuteOfDay","weekdays","timeZone",status,"nextRunAt",visibility,"contextMode","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Asia/Shanghai',$11,$12,$13,'task',now()-$14*interval '1 hour',COALESCE($15::timestamp, now()))`,
      [
        id,
        team.id,
        user.userId,
        chatId,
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
        updatedAt,
      ],
    );
    const runIds = [];
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      const occId = randomUUID();
      runIds.push(occId);
      const runAt = r.at ?? hoursFromNow(-(i + 1) * 24);
      let msgId = null;
      if (r.text !== undefined || r.assistantStatus) {
        msgId = randomUUID();
        const parts = r.text
          ? [{
              type: "tool-post_message",
              toolCallId: occId,
              state: "output-available",
              input: { message: r.text },
              output: { ok: true },
            }]
          : [];
        await t.query(
          `INSERT INTO message (id,"organizationId","chatId",role,parts,status,error,"turnId","createdAt","finishedAt") VALUES
           ($1,$2,$3,'user','[]',NULL,NULL,$1,$7,NULL), ($4,$2,$3,'assistant',$5,$6,$8,$1,$7,$9)`,
          [
            msgId,
            team.id,
            chatId,
            randomUUID(),
            JSON.stringify(parts),
            r.assistantStatus ?? "done",
            runAt,
            r.error ?? null,
            r.finishedAt === null ? null : (r.finishedAt ?? runAt),
          ],
        );
      }
      await t.query(
        `INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","executedAt",status,error,trigger,"messageId")
         VALUES ($1,$2,$3,$3,$4,$5,'schedule',$6)`,
        [occId, id, runAt, r.occurrenceStatus ?? (r.status === "delivered" ? "executed" : r.status), r.error ?? null, msgId],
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

  // Ada's active Slack-initiated finite goal in #销售 (L2, Q14, D1, D5, E31 — screens 30 & 31)
  const interviewGoalId = await seedGoal(ada, {
    title: "约 10 场客户访谈",
    channel: "CSALES",
    visibility: "org",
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

  // Ada's private Slack channel goal (#绝密客户): visible to Ada, NEVER leaked to Bob
  const secretSlackGoalId = await seedGoal(ada, {
    title: "重点大客户保密沟通",
    channel: "CSECRET",
    visibility: "org",
    createdHoursAgo: 40,
    next: hoursFromNow(10),
    board: {
      doneWhen: "完成保密协议签字",
      plan: [{ step: "发法务条款", done: false }],
      progress: "等待法务回复",
    },
  });

  // Ada's shared web finite goal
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

  // Ada's completed goal (reopen check)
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

  // Ada's private web goal (E26 unauthorized access check by Bob)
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

  // Ada's recurring weekly task with a real delivery-failure code (E1, E6)
  const nextMondayShanghai = (() => {
    const shanghai = new Date(Date.now() + 8 * 3_600_000);
    const dow = shanghai.getUTCDay();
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
      { status: "failed", occurrenceStatus: "failed", error: "slack_task_audience_unavailable" },
      { status: "delivered", text: "上周新增 12 个商机，成交 3 笔，总金额 28 万元。" },
    ],
  });

  // Ada's recurring daily task (E4 checkbox + 6s undo + task modal + duplicate)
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

  // Ada's event automation with Webhook + script (E1, O2)
  const eventTaskId = await seedEvent(ada, {
    title: "大额订单提醒",
    instruction: "有超过 1 万元的订单时立即通知我。",
    scriptSource: "export default function handle(event) {\n  if (event.amount >= 10000) return { notify: true };\n  return null;\n}",
  });

  // Ada's UPCOMING one-time reminder (E1 in In progress; check off -> "已完成，不再提醒" + 6s Undo restores exact nextRunAt!)
  const onceUpcomingSlot = shanghaiWallAndUtc(3, 15, 0);
  const onceTask = await seedReminder(ada, {
    title: "给 Robin 打电话",
    instruction: "提醒我下午 3 点给 Robin 回电话确认周六访谈时间。",
    kind: "once",
    localStart: onceUpcomingSlot.localStart,
    nextRunAt: onceUpcomingSlot.utcIso,
  });

  // Ada's EXECUTED & SUCCEEDED one-time reminder (E13: in Completed with "…提醒过了", past time -> cannot reopen, shows notice in modal)
  const onceRemindedSlot = shanghaiWallAndUtc(-1, 15, 0);
  const onceRemindedTask = await seedReminder(ada, {
    title: "确认季度合同签章",
    instruction: "提醒我确认季度合同签章进度。",
    kind: "once",
    localStart: onceRemindedSlot.localStart,
    status: "completed",
    runs: [
      { status: "delivered", at: onceRemindedSlot.utcIso, text: "已提醒：请确认季度合同签章进度。" },
    ],
  });

  // Ada's FAILED one-time reminder (WhatsApp target matching whatsapp_window_closed failure; stays in In progress with delivery failure reason; owner can clear via cancel with NO Undo; modal still shows not sent + original reason, never "提醒过了")
  const onceFailedSlot = shanghaiWallAndUtc(-2, 11, 0);
  const onceFailedTask = await seedReminder(ada, {
    title: "给财务发付款凭证",
    instruction: "提醒财务核对 12 月供应商付款凭证。",
    kind: "once",
    platform: "whatsapp",
    localStart: onceFailedSlot.localStart,
    status: "completed",
    runs: [
      { status: "failed", occurrenceStatus: "failed", at: onceFailedSlot.utcIso, error: "whatsapp_window_closed" },
    ],
  });

  // Ada's PRE-LAUNCH HIDDEN one-time reminder (ended strictly before WAKA_UNIFIED_GOALS_SINCE -> omitted from list, direct link still opens!)
  const cutoverIso = hoursFromNow(-48);
  const preLaunchIso = hoursFromNow(-72);
  const preLaunchSlot = shanghaiWallAndUtc(-3, 10, 0);
  const hiddenPreLaunchOnce = await seedReminder(ada, {
    title: "上线前已完成提醒",
    instruction: "提醒我整理上个月会议记录。",
    kind: "once",
    localStart: preLaunchSlot.localStart,
    status: "completed",
    updatedAt: preLaunchIso,
    runs: [
      { status: "delivered", at: preLaunchIso, finishedAt: preLaunchIso, text: "已提醒：请整理上个月会议记录。" },
    ],
  });

  // Ada's user-paused recurring task (E2 appears in Completed, reopenable)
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
    fakeSlack,
    cutoverIso,
    interviewGoalId,
    secretSlackGoalId,
    quoteGoalId,
    creditsGoalId,
    doneGoalId,
    privateGoalId,
    weeklyTask,
    dailyTask,
    eventTaskId,
    onceTask,
    onceUpcomingSlot,
    onceRemindedTask,
    onceFailedTask,
    hiddenPreLaunchOnce,
    pausedTask,
    teamGoalBobId,
    teamGoalLinId,
    seedGoal,
  };
}

test(
  "unified-goals off keeps legacy pages unchanged; unified-goals on lists one-time reminders, sources, settings routines, and redirects with desktop/mobile/dark proof",
  async (t) => {
    const ws = await seedUnifiedWorkspace(t);
    const markStarterRewardsSeen = async (p) => {
      await p.addInitScript((orgId) => {
        window.localStorage.setItem(`waka:starter-rewards-seen:${orgId}`, JSON.stringify(["signup", "slack", "chat_app", "team"]));
      }, ws.team.id);
    };

    try {
      // ---- 1. Flag OFF (default): verify zero change & capture BEFORE screenshots ----
      const pageOff = await t.page(ws.ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await markStarterRewardsSeen(pageOff);
      await pageOff.goto("/goals");
      await pageOff.getByRole("link", { name: "新建目标" }).waitFor({ timeout: 60_000 });
      await pageOff.locator('[data-sidebar="menu"]').getByRole("link", { name: "自动任务" }).waitFor();
      await saveProof(t, pageOff, "01-before-goals.png", "改前：开关关闭时的目标页与侧栏", { dir: BEFORE_PROOF_DIR || PROOF_DIR });

      await pageOff.goto("/reminders");
      await pageOff.getByRole("button", { name: "新建任务" }).waitFor({ timeout: 60_000 });
      await pageOff.getByText("销售周报").waitFor({ timeout: 30_000 });
      await saveProof(t, pageOff, "02-before-reminders.png", "改前：开关关闭时的自动任务页", { dir: BEFORE_PROOF_DIR || PROOF_DIR });

      await pageOff.goto("/team");
      await pageOff.getByRole("heading", { name: "团队", level: 1 }).waitFor({ timeout: 60_000 });
      t.assert.equal(await pageOff.getByText("系统例行检查").count(), 0, "Flag OFF: Settings does not show System routines");
      await saveProof(t, pageOff, "03-before-settings-team.png", "改前：开关关闭时的团队设置页（不含系统例行检查）", { dir: BEFORE_PROOF_DIR || PROOF_DIR });

      // ---- 2. Flag ON: start dedicated web+eve instance with Fake Slack, Fake Model, WAKA_FLAG_UNIFIED_GOALS=1, WAKA_BILLING=1, WAKA_UNIFIED_GOALS_SINCE ----
      const { PORT: _port, BETTER_AUTH_URL: _authUrl, WAKA_NEXT_DIST_DIR: _distDir, ...baseEnv } = t.stack.env;
      const web = await t.stack.startWeb(
        "unified-goals-on",
        {
          ...baseEnv,
          ...ws.fakeSlack.env,
          NODE_OPTIONS: `${baseEnv.NODE_OPTIONS} --import=${fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url))}`,
          WAKA_E2E_FAKE_MODEL: "1",
          WAKA_E2E_MODEL_LOG: join(baseEnv.WAKA_LOCAL_BLOB_DIR, "..", "unified-goals-model.log"),
          WAKA_MODEL: "anthropic/claude-sonnet-5.6",
          WAKA_MODEL_CONTEXT_TOKENS: "200000",
          AI_GATEWAY_API_KEY: "local-only",
          WAKA_FLAG_UNIFIED_GOALS: "1",
          WAKA_BILLING: "1",
          WAKA_UNIFIED_GOALS_SINCE: `${ws.team.id}=${ws.cutoverIso}`,
        },
        { cleanEnv: true },
      );
      try {
        for (const route of [
          "/goals",
          "/goals/new",
          "/reminders",
          "/team",
          "/channels",
          `/api/orgs/${ws.team.id}/goals`,
          `/api/orgs/${ws.team.id}/reminders`,
          `/api/orgs/${ws.team.id}/event-triggers`,
        ]) {
          await fetch(`${web.url}${route}`).catch(() => undefined);
        }

        const page = await t.page(ws.ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
        await markStarterRewardsSeen(page);

        // Connect fake Slack so Slack channel origins (#销售, #绝密客户) and thread links resolve cleanly.
        await page.goto(`${web.url}/channels`);
        await page.getByRole("link", { name: /连接 Slack|添加到 Slack|Add to Slack/ }).click({ timeout: 60_000 });
        await page.getByRole("link", { name: "Allow" }).click();
        await page.locator('[data-sidebar="menu"]').getByRole("link", { name: "目标" }).waitFor({ timeout: 60_000 });

        await page.goto(`${web.url}/goals`);

        // E1 & L1: Sidebar hides Automations; Goals has no badge; header shows "+ 新建目标" (no ··· Automations menu, no bottom prompt)
        await page.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 120_000 });
        await page.getByRole("heading", { name: "目标", level: 1 }).waitFor();
        await page.getByRole("button", { name: "新建目标" }).waitFor();
        const sidebarLinks = page.locator('[data-sidebar="menu"]').getByRole("link");
        t.assert.equal(await sidebarLinks.filter({ hasText: "自动任务" }).count(), 0, "E1: sidebar hides Automations");
        t.assert.equal((await sidebarLinks.filter({ hasText: "目标" }).innerText()).trim(), "目标", "V2: Goals menu item has no count badge");
        t.assert.equal(await page.getByRole("link", { name: "其他事，直接跟我说" }).count(), 0, "R6: bottom direct-prompt row removed");

        // E1: Active list contains finite goals + recurring tasks + event automation + upcoming one-time + failed one-time!
        await page.getByRole("button", { name: /销售周报/ }).waitFor();
        await page.getByRole("button", { name: /行业新闻摘要/ }).waitFor();
        await page.getByRole("button", { name: /大额订单提醒/ }).waitFor();
        await page.getByRole("button", { name: /给 Robin 打电话/ }).waitFor();
        await page.getByRole("button", { name: /给财务发付款凭证/ }).waitFor();
        await page.getByRole("button", { name: /整理季度客户名单/ }).waitFor();
        await page.getByText("积分用完了，等你加").waitFor();

        // Pre-launch hidden one-time reminder is NOT listed anywhere
        t.assert.equal(await page.getByText("上线前已完成提醒").count(), 0, "Pre-launch ended one-off hidden from list");

        // L2: Slack origin label shows "Slack #销售" on the row (and private channel shows "Slack #绝密客户" for Ada who is a member)
        const interviewRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="goal:${ws.interviewGoalId}"]`) });
        await interviewRow.getByText("Slack #销售", { exact: true }).waitFor({ timeout: 30_000 });
        const failedOnceRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="once:${ws.onceFailedTask.id}"]`) });
        await failedOnceRow.getByText("结果发不出去，等你处理").waitFor();
        t.assert.equal(await failedOnceRow.getByText(/提醒过了/).count(), 0, "Failed one-off never reads 提醒过了");

        await assertNoOverflow(t, page, "desktop-list");
        await saveProof(t, page, "01-desktop-list-usual.png", "改后（桌面）：目标列表含一次性提醒（进行中与失败）、Slack #销售 来源与标题旁新建目标按钮");

        // E2 & E13: Expand "已完成 N": contains executed one-time ("…提醒过了"), completed goal, and user-paused recurring task
        const completedToggle = page.getByRole("button", { name: /已完成 3/ });
        await completedToggle.waitFor();
        await completedToggle.click();
        const remindedOnceRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="once:${ws.onceRemindedTask.id}"]`) });
        await remindedOnceRow.waitFor();
        await remindedOnceRow.getByText(/提醒过了/).waitFor();
        // Past executed one-time reminder has NO reopen checkbox
        t.assert.equal(await remindedOnceRow.getByRole("checkbox").count(), 0, "ST7: past one-off has no fake reopen checkbox");
        await page.getByRole("button", { name: /每月核对报销明细/ }).waitFor();
        await page.getByRole("button", { name: /回复 Q4 客户问卷/ }).waitFor();
        await saveProof(t, page, "02-desktop-list-completed.png", "改后（桌面）：展开「已完成」，含已提醒一次性目标（「…提醒过了」无假放回复选框）与用户暂停任务");

        // Modal 1: Slack-initiated finite goal modal (D1, D5, Q14 — screen 31)
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.locator(`button[data-goal-row-key="goal:${ws.interviewGoalId}"]`).click();
        await page.waitForURL((u) => u.searchParams.get("goal") === ws.interviewGoalId);
        const goalDialog = page.getByRole("dialog");
        await goalDialog.getByText(/来自 Slack #销售/).waitFor({ timeout: 30_000 });
        const discussSlackLink = goalDialog.getByRole("link", { name: "去 Slack 讨论" });
        await discussSlackLink.waitFor();
        t.assert.match(await discussSlackLink.getAttribute("href"), /^https:\/\/northstar\.slack\.com\/archives\/CSALES\//);
        const waitingSlackLink = goalDialog.getByRole("link", { name: /等你回答：Robin 只有周六有空/ });
        await waitingSlackLink.waitFor();
        t.assert.match(await waitingSlackLink.getAttribute("href"), /^https:\/\/northstar\.slack\.com\/archives\/CSALES\//);
        await saveProof(t, page, "03-desktop-modal-slack-source.png", "改后（桌面）：Slack 发起目标弹层（日期后写「来自 Slack #销售」、「去 Slack 讨论」、点击等待条打开原话题）");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // Modal 2: Recurring task modal + Duplicate menu (09.png)
        await page.locator(`button[data-goal-row-key="schedule:${ws.dailyTask.id}"]`).click();
        const taskDialog = page.getByRole("dialog");
        await taskDialog.getByText("每次的结果").waitFor();
        await saveProof(t, page, "04-desktop-modal-recurring.png", "改后（桌面）：重复目标弹层（下次时间、发到、指令、每次的结果、立即运行）");
        await taskDialog.getByRole("button", { name: "更多" }).click();
        await page.getByRole("menuitem", { name: "复制" }).waitFor();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // Modal 3: Executed past one-time reminder -> shows "提醒过了" + explicit past-time cannot-reopen notice, no fake reopen button
        await page.locator(`button[data-goal-row-key="once:${ws.onceRemindedTask.id}"]`).click();
        const remindedDialog = page.getByRole("dialog");
        await remindedDialog.getByText(/提醒过了/).waitFor();
        await remindedDialog.getByText("这个一次性目标的时间已过，目前还不能重新安排或放回进行中。").waitFor();
        t.assert.equal(await remindedDialog.getByRole("button", { name: "立即运行" }).count(), 0, "One-time reminder has no Run now button");
        await saveProof(t, page, "05-desktop-modal-once-reminded.png", "改后（桌面）：已提醒一次性目标弹层（明确说明时间已过不能放回，不提供假放回）");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // Modal 4: Webhook event automation modal -> preserves Webhook setup / signature guide and script viewer (O2)
        await page.locator(`button[data-goal-row-key="event:${ws.eventTaskId}"]`).click();
        const webhookDialog = page.getByRole("dialog");
        await webhookDialog.getByRole("heading", { name: "大额订单提醒" }).waitFor();
        await webhookDialog.getByRole("button", { name: /新建设置链接|New setup link/ }).waitFor();
        await webhookDialog.getByText(/event\.amount >= 10000/).waitFor();
        await saveProof(t, page, "06-desktop-modal-webhook.png", "改后（桌面）：Webhook 监听目标弹层保留 Webhook 设置、签名指引与脚本展示");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // Team tab
        await page.getByRole("tab", { name: "团队" }).click();
        await page.getByRole("button", { name: /1 月 20 日客户沙龙/ }).waitFor();
        await page.getByRole("button", { name: "新建目标" }).waitFor();
        // Verify right-hand visibility labels align vertically across rows with and without a `···` menu
        const allTeamBox = await page.getByText("全团队", { exact: true }).boundingBox();
        const onlyYouBox = await page.getByText("只有你", { exact: true }).boundingBox();
        t.assert.ok(allTeamBox && onlyYouBox, "Team visibility tags have bounding boxes");
        t.assert.ok(
          Math.abs((allTeamBox.x + allTeamBox.width) - (onlyYouBox.x + onlyYouBox.width)) <= 1.5,
          `Right-hand visibility labels must align (got ${allTeamBox.x + allTeamBox.width} vs ${onlyYouBox.x + onlyYouBox.width})`,
        );
        await saveProof(t, page, "07-desktop-team-tab.png", "改后（桌面）：「团队」标签页仍显示「+ 新建目标」按钮且右侧可见范围列对齐");

        // Settings (/team): System routines moved to Settings and admin can toggle (A14, O1)
        await page.goto(`${web.url}/team`);
        const routinesHeading = page.getByRole("heading", { name: "系统例行检查" });
        await routinesHeading.waitFor({ timeout: 60_000 });
        await page.getByText("正在读取团队数据").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
        const routinesList = page.getByRole("list", { name: "系统例行检查" });
        await routinesList.waitFor({ timeout: 30_000 });
        await routinesHeading.scrollIntoViewIfNeeded();
        await saveProof(t, page, "08-desktop-settings-system-routines.png", "改后（桌面）：设置页（/team）里的系统例行检查，支持管理员开关");
        const toggleBtn = routinesList.getByRole("button").first();
        const beforeToggleLabel = await toggleBtn.innerText();
        await toggleBtn.click();
        await page.waitForFunction(
          (prev) => {
            const btn = document.querySelector('ul[aria-label="系统例行检查"] button');
            return Boolean(btn && btn.textContent && btn.textContent.trim() !== prev && !btn.hasAttribute("disabled"));
          },
          beforeToggleLabel.trim(),
          { timeout: 30_000 },
        );

        // Dark mode verification: verify full list (goals + reminders + events + completed count) loaded before screenshotting
        await page.goto(`${web.url}/goals`);
        await page.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 30_000 });
        await page.getByRole("button", { name: /给财务发付款凭证/ }).waitFor();
        await page.getByRole("button", { name: /销售周报/ }).waitFor();
        await page.getByRole("button", { name: /行业新闻摘要/ }).waitFor();
        await page.getByRole("button", { name: /给 Robin 打电话/ }).waitFor();
        await page.getByRole("button", { name: /已完成 3/ }).waitFor();
        await page.evaluate(() => document.documentElement.classList.add("dark"));
        await assertNoOverflow(t, page, "desktop-dark");
        await saveProof(t, page, "09-desktop-dark.png", "改后（桌面深色）：深色模式下的完整目标列表（含一次性提醒与自动任务）");
        await page.evaluate(() => document.documentElement.classList.remove("dark"));

        // Slow-reminders & partial-failure gate verification:
        // 1) Hold /api/orgs/.../reminders while /goals already succeeded -> must stay on skeleton (no half-loaded list or wrong Completed count).
        // 2) Once reminders returns -> full list renders together.
        // 3) If reminders returns 500 -> does not spin forever; shows goals + PageLoadError banner.
        const gatePage = await t.page(ws.ada, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
        await markStarterRewardsSeen(gatePage);
        let releaseReminders;
        const remindersReleased = new Promise((resolve) => {
          releaseReminders = resolve;
        });
        let remindersIntercepted;
        const remindersHit = new Promise((resolve) => {
          remindersIntercepted = resolve;
        });
        await gatePage.route(`**/api/orgs/${ws.team.id}/reminders`, async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          remindersIntercepted();
          await remindersReleased;
          await route.continue();
        });
        const goalsResponded = gatePage.waitForResponse(
          (r) => r.url().endsWith(`/api/orgs/${ws.team.id}/goals`) && r.status() === 200,
        );
        await gatePage.goto(`${web.url}/goals`, { waitUntil: "domcontentloaded" });
        await Promise.all([goalsResponded, remindersHit]);
        await gatePage.waitForTimeout(300);
        await gatePage.locator('[data-slot="skeleton"]').first().waitFor({ timeout: 5_000 });
        t.assert.equal(await gatePage.getByRole("button", { name: /约 10 场客户访谈/ }).count(), 0, "Slow reminders must not show half-loaded goals list");
        t.assert.equal(await gatePage.getByRole("button", { name: /^已完成/ }).count(), 0, "Slow reminders must not show wrong Completed count");
        releaseReminders();
        await gatePage.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 30_000 });
        await gatePage.getByRole("button", { name: /给财务发付款凭证/ }).waitFor();
        await gatePage.getByRole("button", { name: /已完成 3/ }).waitFor();
        await gatePage.unrouteAll();

        await gatePage.route(`**/api/orgs/${ws.team.id}/reminders`, async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "reminders_unavailable" }) });
        });
        await gatePage.goto(`${web.url}/goals`);
        await gatePage.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 30_000 });
        await gatePage.getByRole("button", { name: "重试" }).waitFor({ timeout: 15_000 });
        await gatePage.close();

        // ---- 3. 390px Mobile browser screenshots (list with inline source, modal, Settings system routines) ----
        const mobilePage = await t.page(ws.ada, { locale: "zh", viewport: MOBILE, touch: true, timezoneId: "Asia/Shanghai" });
        await markStarterRewardsSeen(mobilePage);
        await mobilePage.goto(`${web.url}/goals`);
        await mobilePage.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 60_000 });
        await mobilePage.locator("li", { has: mobilePage.locator(`button[data-goal-row-key="goal:${ws.interviewGoalId}"]`) }).getByText("· Slack #销售").waitFor({ timeout: 30_000 });
        await assertNoOverflow(t, mobilePage, "mobile-list");
        await saveProof(t, mobilePage, "10-mobile-list-source.png", "改后（390px 手机）：来源接在说明后面，一次性目标与新建目标按钮均可看可点");

        await mobilePage.locator(`button[data-goal-row-key="goal:${ws.interviewGoalId}"]`).click();
        await mobilePage.getByRole("dialog").getByText(/来自 Slack #销售/).waitFor({ timeout: 30_000 });
        await assertNoOverflow(t, mobilePage, "mobile-modal");
        await saveProof(t, mobilePage, "11-mobile-modal-slack-source.png", "改后（390px 手机）：Slack 来源目标弹层");
        await mobilePage.keyboard.press("Escape");
        await mobilePage.getByRole("dialog").waitFor({ state: "detached" });

        await mobilePage.goto(`${web.url}/team`);
        const mobileRoutinesHeading = mobilePage.getByRole("heading", { name: "系统例行检查" });
        await mobilePage.getByRole("list", { name: "系统例行检查" }).waitFor({ timeout: 60_000 });
        await mobileRoutinesHeading.scrollIntoViewIfNeeded();
        await assertNoOverflow(t, mobilePage, "mobile-settings");
        await saveProof(t, mobilePage, "12-mobile-settings-system-routines.png", "改后（390px 手机）：设置页中的系统例行检查");

        // ---- 4. Interactive mutation & flow verifications ----

        // 4a. Failed one-time reminder modal while still In progress (captured before any toast fires)
        await page.locator(`button[data-goal-row-key="once:${ws.onceFailedTask.id}"]`).click();
        const failedActiveDialog = page.getByRole("dialog");
        await failedActiveDialog.getByText("结果发不出去，等你处理").waitFor({ timeout: 15_000 });
        await failedActiveDialog.getByText("WhatsApp 私聊").waitFor();
        await saveProof(t, page, "13a-desktop-modal-once-failed-active.png", "改后（桌面）：执行失败的一次性目标留在进行中，弹层展示 WhatsApp 发送目标、失败原因与标为完成入口");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // 4b. Upcoming one-time reminder: check off -> "已完成，不再提醒" + Undo -> DB status is active with EXACT original nextRunAt!
        const onceCheckbox = page.getByRole("checkbox", { name: "标为完成：给 Robin 打电话" });
        const [pauseResp] = await Promise.all([
          page.waitForResponse((r) => r.url().includes(`/reminders/${ws.onceTask.id}`) && r.request().method() === "PATCH"),
          onceCheckbox.click(),
        ]);
        t.assert.equal(pauseResp.status(), 200, "Checking off upcoming one-off pauses via PATCH");
        const onceToast = page.locator("[data-sonner-toast]").filter({ hasText: "已完成，不再提醒" }).first();
        await onceToast.waitFor({ timeout: 30_000 });
        const [undoResp] = await Promise.all([
          page.waitForResponse((r) => r.url().includes(`/reminders/${ws.onceTask.id}`) && r.request().method() === "PATCH"),
          onceToast.getByRole("button", { name: "撤销" }).click(),
        ]);
        t.assert.equal(undoResp.status(), 200, "Undo resumes upcoming one-off via PATCH");
        await page.getByRole("checkbox", { name: "标为完成：给 Robin 打电话" }).waitFor({ timeout: 30_000 });
        const [restoredOnce] = await t.query(
          'SELECT status, to_char("nextRunAt", \'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\') AS "nextRunAtUtc" FROM reminder WHERE id = $1',
          [ws.onceTask.id],
        );
        t.assert.equal(restoredOnce.status, "active", "Undo restores upcoming one-off to active");
        t.assert.equal(restoredOnce.nextRunAtUtc, ws.onceUpcomingSlot.utcIso, "Undo preserves exact original scheduled time");
        await page.locator(`button[data-goal-row-key="once:${ws.onceTask.id}"]`).click();
        const upcomingDialog = page.getByRole("dialog");
        await upcomingDialog.getByText("计划时间", { exact: true }).waitFor({ timeout: 15_000 });
        t.assert.equal(await upcomingDialog.getByText("下次运行").count(), 0, "A one-time goal has a scheduled time, not a next run");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // 4c. Failed one-time reminder: check off -> cancels via DELETE with NO Undo -> moves to Completed -> modal still shows not sent + original reason, never "提醒过了"
        const [cancelResp] = await Promise.all([
          page.waitForResponse((r) => r.url().includes(`/reminders/${ws.onceFailedTask.id}`) && r.request().method() === "DELETE"),
          page.getByRole("checkbox", { name: "标为完成：给财务发付款凭证" }).click(),
        ]);
        t.assert.equal(cancelResp.status(), 200, "Clearing failed one-off uses existing DELETE cancel endpoint");
        const clearedToast = page.locator("[data-sonner-toast]").filter({ hasText: "已完成，不再提醒" }).last();
        await clearedToast.waitFor({ timeout: 30_000 });
        t.assert.equal(await clearedToast.getByRole("button", { name: "撤销" }).count(), 0, "Clearing failed past one-off must NOT offer Undo");
        const [clearedRow] = await t.query("SELECT status FROM reminder WHERE id = $1", [ws.onceFailedTask.id]);
        t.assert.equal(clearedRow.status, "cancelled", "Clearing failed one-off uses existing cancel endpoint");
        await page.getByRole("button", { name: /已完成 4/ }).click();
        const clearedOnceBtn = page.locator(`button[data-goal-row-key="once:${ws.onceFailedTask.id}"]`);
        await clearedOnceBtn.waitFor({ timeout: 30_000 });
        t.assert.equal((await clearedOnceBtn.innerText()).includes("提醒过了"), false, "Cleared failed one-off never reads 提醒过了");
        await clearedOnceBtn.click();
        const clearedDialog = page.getByRole("dialog");
        await clearedDialog.getByText("这条提醒没有发出去").waitFor({ timeout: 15_000 });
        t.assert.equal((await clearedDialog.innerText()).includes("提醒过了"), false, "Cleared failed one-off modal never reads 提醒过了");
        await saveProof(t, page, "13b-desktop-modal-once-failed-cleared.png", "改后（桌面）：清掉后的失败一次性目标弹层，仍说明未发出与原失败原因，不写「提醒过了」");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });

        // 4c. Duplicate recurring task still works
        await page.locator(`button[data-goal-row-key="schedule:${ws.dailyTask.id}"]`).click();
        await page.getByRole("dialog").getByRole("button", { name: "更多" }).click();
        await page.getByRole("menuitem", { name: "复制" }).click();
        const dupDialog = page.getByRole("dialog").filter({ hasText: "复制自动任务" }).last();
        await dupDialog.waitFor({ timeout: 15_000 });
        await dupDialog.getByRole("button", { name: "创建任务" }).click();
        await dupDialog.waitFor({ state: "detached", timeout: 30_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.getByRole("button", { name: /行业新闻摘要（副本）/ }).waitFor({ timeout: 30_000 });

        // 4d. Team tab -> click "+ 新建目标" -> opens right-side new-goal chat on Mine tab -> create goal with fake model -> stays in side chat (?chat=<id>) and new goal appears in list!
        await page.getByRole("tab", { name: "团队" }).click();
        await page.waitForURL((u) => u.searchParams.get("tab") === "team");
        await page.getByRole("button", { name: "新建目标" }).click();
        await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("chat") === "new");
        t.assert.equal(new URL(page.url()).searchParams.get("tab"), null, "Switched to Mine tab when opening new-goal side chat");
        const newChat = page.locator('[data-slot="goals-side-chat"]');
        const ask = newChat.locator('textarea[name="message"]');
        await ask.waitFor({ timeout: 60_000 });
        await ask.fill("#e2e goal-start Confirm orders by store.");
        await ask.press("Enter");
        const approve = newChat.getByRole("button", { name: /批准并开始|Approve and start/ });
        await approve.waitFor({ timeout: 90_000 });
        await approve.click();
        await page.waitForURL(
          (u) => u.pathname === "/goals" && Boolean(u.searchParams.get("chat")) && u.searchParams.get("chat") !== "new",
          { timeout: 90_000 },
        );
        const createdGoalId = new URL(page.url()).searchParams.get("chat");
        t.assert.equal(new URL(page.url()).searchParams.get("tab"), null, "Remained on Mine tab after creation");
        const createdRow = page.locator(`button[data-goal-row-key="goal:${createdGoalId}"]`);
        await createdRow.waitFor({ timeout: 30_000 });
        await createdRow.click();
        await page.waitForURL((u) => u.searchParams.get("goal") === createdGoalId);
        await page.getByRole("dialog").getByRole("heading", { name: "Confirm orders" }).waitFor({ timeout: 15_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await newChat.getByRole("button", { name: "关闭聊天" }).click();
        await newChat.waitFor({ state: "detached" });

        // 4e. Legacy links: /reminders -> /goals; /reminders/{weekly}?run= -> /goals?task=&run=; /reminders/{once} -> /goals?task=; hidden pre-launch once -> opens modal!
        await page.goto(`${web.url}/reminders`);
        await page.waitForURL((u) => u.pathname === "/goals");
        t.assert.equal(await page.getByRole("tab", { name: "日历" }).count(), 0, "A4: calendar removed");

        const targetRunId = ws.weeklyTask.runIds[1];
        await page.goto(`${web.url}/reminders/${ws.weeklyTask.id}?tab=runs&run=${targetRunId}`);
        await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("task") === ws.weeklyTask.id && u.searchParams.get("run") === targetRunId);
        await page.getByRole("dialog").getByRole("paragraph").filter({ hasText: "上周新增 12 个商机" }).waitFor();

        await page.goto(`${web.url}/reminders/${ws.onceTask.id}`);
        await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("task") === ws.onceTask.id);
        await page.getByRole("dialog").getByRole("heading", { name: "给 Robin 打电话" }).waitFor();

        const hiddenRunId = ws.hiddenPreLaunchOnce.runIds[0];
        await page.goto(`${web.url}/reminders/${ws.hiddenPreLaunchOnce.id}?run=${hiddenRunId}`);
        await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("task") === ws.hiddenPreLaunchOnce.id && u.searchParams.get("run") === hiddenRunId);
        await page.getByRole("dialog").getByRole("heading", { name: "上线前已完成提醒" }).waitFor();
        await page.getByRole("dialog").getByRole("paragraph").filter({ hasText: "已提醒：请整理上个月会议记录。" }).waitFor();

        // 4f. Unauthorized colleague (Bob): private goal, private reminder, hidden pre-launch reminder -> Not found; private Slack channel #绝密客户 NEVER leaked!
        const bobPage = await t.page(ws.bob, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
        await markStarterRewardsSeen(bobPage);
        await bobPage.goto(`${web.url}/goals?tab=team`);
        await bobPage.getByRole("button", { name: /约 10 场客户访谈/ }).waitFor({ timeout: 60_000 });
        await bobPage.getByText("Slack #销售", { exact: true }).waitFor({ timeout: 30_000 });
        t.assert.equal(await bobPage.getByText(/绝密客户|重点大客户保密沟通/).count(), 0, "Private Slack channel goal and name never leaked to non-member");

        await bobPage.goto(`${web.url}/goals?goal=${ws.privateGoalId}`);
        await bobPage.getByRole("dialog").getByText("找不到这个目标").waitFor({ timeout: 60_000 });
        await bobPage.goto(`${web.url}/reminders/${ws.weeklyTask.id}`);
        await bobPage.getByText("找不到这个自动任务").waitFor({ timeout: 60_000 });
        await bobPage.goto(`${web.url}/goals?task=${ws.hiddenPreLaunchOnce.id}`);
        await bobPage.getByRole("dialog").getByText("找不到这个自动任务").waitFor({ timeout: 60_000 });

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
    } finally {
      await ws.fakeSlack.close();
    }
  },
  { timeout: 360_000 },
);

test(
  "unified-goals fixes: double-click checkbox guard, 3 credit-pause states, and missing run notice",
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
       VALUES ($1,$2,$3,$3,'executed','schedule',$4)`,
      [existingRunId, taskId, hoursFromNow(-24), runMsgId],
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

      const balanceDone = page.waitForResponse((res) => res.url().includes(`/api/orgs/${team.id}/billing?view=balance`));
      await page.goto(`${web.url}/goals`);
      await Promise.all([
        balanceDone,
        page.getByRole("button", { name: /整理季度客户名单/ }).waitFor({ timeout: 120_000 }),
      ]);
      await t.query('UPDATE credit_grant SET "remainingMicros" = 0 WHERE "organizationId" = $1', [team.id]);
      await page.reload();
      await page.getByRole("button", { name: /整理季度客户名单/ }).waitFor({ timeout: 60_000 });

      const ownCapRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="goal:${ownCapGoalId}"]`) });
      const teamCreditsRow = page.locator("li", { has: page.locator(`button[data-goal-row-key="goal:${teamCreditsGoalId}"]`) });
      await ownCapRow.getByText("积分用完了，等你加").waitFor({ timeout: 30_000 });
      await teamCreditsRow.getByText("团队缺积分，补上后才会继续运行").waitFor({ timeout: 30_000 });
      t.assert.equal(await teamCreditsRow.getByRole("link", { name: "团队缺积分，补上后才会继续运行" }).getAttribute("href"), "/billing");

      await t.query(
        `INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
         VALUES ($1, $2, 'manual', 50000000, 50000000)`,
        [randomUUID(), team.id],
      );
      await page.reload();
      await page.getByRole("button", { name: /跟进潜在合作线索/ }).waitFor({ timeout: 60_000 });

      const readyListBtn = teamCreditsRow.getByRole("button", { name: "团队积分已补上，点这里继续" });
      await readyListBtn.waitFor({ timeout: 30_000 });

      // Colleague (non-owner) sees muted text and cannot resume
      const bobPage = await t.page(bob, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await markStarterRewardsSeen(bobPage);
      await bobPage.goto(`${web.url}/goals?tab=team`);
      await bobPage.getByRole("button", { name: /跟进潜在合作线索/ }).waitFor({ timeout: 60_000 });
      await bobPage.getByText("团队积分已补上，等陈明继续").waitFor({ timeout: 30_000 });
      await bobPage.close();

      await readyListBtn.click();
      const resumeBanner = page.getByRole("dialog").getByRole("button", { name: "团队积分已补上，点这里继续" });
      await resumeBanner.waitFor({ timeout: 30_000 });
      await resumeBanner.click();
      await resumeBanner.waitFor({ state: "detached", timeout: 30_000 });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // Missing ?run= notice
      await page.goto(`${web.url}/reminders/${taskId}?run=nonexistent-run-999`);
      await page.waitForURL((u) => u.pathname === "/goals" && u.searchParams.get("task") === taskId && u.searchParams.get("run") === "nonexistent-run-999");
      await page.getByRole("dialog").getByText("找不到这次运行，下面是现有的记录").waitFor({ timeout: 30_000 });
      await saveProof(t, page, "08-missing-run-notice-modal.png", "运行编号不存在时，在现有运行记录上方显示提示", { dir: FIXES_PROOF_DIR });

      // Double-click checkbox guard
      await page.goto(`${web.url}/goals`);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 A" }).waitFor({ timeout: 30_000 });
      const goalPatches = [];
      const trackGoalPatch = (req) => {
        if (req.method() === "PATCH" && /\/api\/orgs\/[^/]+\/goals\/[^/]+$/.test(req.url())) {
          goalPatches.push({ url: req.url(), body: req.postDataJSON() });
        }
      };
      page.on("request", trackGoalPatch);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 A" }).dblclick();
      await page.waitForTimeout(700);
      await page.getByRole("checkbox", { name: "标为完成：双击验证目标 B" }).waitFor({ timeout: 15_000 });
      t.assert.equal(goalPatches.length, 1, `Active double-click must send exactly 1 PATCH, saw ${goalPatches.length}`);
      t.assert.ok(goalPatches[0].url.endsWith(`/goals/${activeA}`));
      page.off("request", trackGoalPatch);

      // A question answered elsewhere leaves the open dialog by itself, without a reload or a return to the page.
      const waitingBoard = { log: [], doneWhen: "完成 B", plan: [{ step: "第一步", done: false }], waitingFor: "周几开会", waitingSince: new Date().toISOString() };
      await t.query("UPDATE reminder SET board = $2 WHERE id = $1", [activeB, JSON.stringify(waitingBoard)]);
      await page.goto(`${web.url}/goals`);
      await page.locator(`button[data-goal-row-key="goal:${activeB}"]`).click();
      const question = page.getByRole("dialog").getByText("等你回答：周几开会").first();
      await question.waitFor({ timeout: 30_000 });
      await t.query("UPDATE reminder SET board = $2 WHERE id = $1", [activeB, JSON.stringify({ ...waitingBoard, waitingFor: undefined, waitingSince: undefined })]);
      await question.waitFor({ state: "detached", timeout: 15_000 });
      await page.getByRole("dialog").getByText("双击验证目标 B").first().waitFor();

      t.assert.deepEqual(page.errors, [], "No console or 5xx errors in unified goals fixes verification");
    } finally {
      await web.stop();
    }
  },
  { timeout: 360_000 },
);

test(
  "unified-goals system-paused tasks: event failures, delivery_failed, and creator_left stay in Active with actions and non-manager gray hints",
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
      for (const route of ["/goals", `/api/orgs/${team.id}/reminders`, `/api/orgs/${team.id}/event-triggers`]) {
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
          let resp;
          try {
            resp = await route.fetch();
          } catch {
            await route.abort().catch(() => undefined);
            return;
          }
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

      await page.goto(`${web.url}/goals`);
      await page.getByRole("button", { name: /大额订单提醒/ }).waitFor({ timeout: 120_000 });
      await page.getByText("连续 3 次没跑成，已停下").waitFor({ timeout: 30_000 });
      await page.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /^已完成 1$/ }).waitFor({ timeout: 30_000 });

      await page.getByRole("tab", { name: "团队" }).click();
      await page.getByRole("button", { name: /客户回访巡检/ }).waitFor({ timeout: 30_000 });
      await page.getByText("创建者已离开团队，已停下。还需要的话请新建一个").waitFor({ timeout: 30_000 });

      await page.locator(`button[data-goal-row-key="schedule:${creatorLeftId}"]`).click();
      const leftDialog = page.getByRole("dialog");
      await leftDialog.getByRole("button", { name: "标为完成" }).waitFor();
      t.assert.equal(await leftDialog.getByRole("button", { name: "继续" }).count(), 0, "Non-creator admin does not see Resume for creator_left");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      const linPage = await t.page(lin, { locale: "zh", viewport: DESKTOP, timezoneId: "Asia/Shanghai" });
      await attachPausedForShim(linPage);
      await linPage.goto(`${web.url}/goals?tab=team`);
      await linPage.getByRole("button", { name: /销售周报/ }).waitFor({ timeout: 60_000 });
      await linPage.locator(`button[data-goal-row-key="schedule:${deliveryFailedId}"]`).click();
      const linDialog = linPage.getByRole("dialog");
      await linDialog.getByText("结果一直送不到，已停下").waitFor({ timeout: 30_000 });
      t.assert.equal(await linDialog.getByRole("button", { name: "继续" }).count(), 0, "Non-manager cannot Resume");
      t.assert.equal(await linDialog.getByRole("button", { name: "标为完成" }).count(), 0, "Non-manager cannot Mark complete");
      await linPage.close();

      await saveProof(t, page, "01-system-paused-team.png", "系统停任务留在进行中", { dir: SYSTEM_PAUSED_PROOF_DIR });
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
      const input = page.getByRole("textbox", { name: "Message Setall" });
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
