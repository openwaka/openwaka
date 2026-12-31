// Right-side goal chat behind WAKA_FLAG_UNIFIED_GOALS:
// - Web-initiated goals open in the right-side chat (row menu Discuss, row waiting hint, modal Discuss / waiting hint, Activity)
// - Non-modal modal + side-chat coexistence (D5, C4): backdrop covers left page including sidebar, Esc closes topmost layer and restores focus, Discuss hidden while chat open for same goal
// - Zero horizontal/vertical shift of left content on open/close (C2, E8) and focus restoration
// - Width ~40% clamped to 400–680px on wide desktop (>=1100px); full-screen with top-left Back below 1100px (390, 834, 1024)
// - Modal A + Side Chat B independent behavior and zero composer draft leak when switching goals
// - E14 identical waiting message highlight + composer focus from modal vs Activity
// - E29 single-goal scoped discussion, header title + visibility, empty conversation copy
// - Legacy /goals/{id} redirects preserving query params & neutral 404 for unauthorized/missing goals
// - Slack & Teams non-web boundaries (Slack opens thread permalink, Teams stays on /goals/{id})
// - Permissions: org-visible non-owner reads without composer; unauthorized cannot open private goal
import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { startFakeSlack } from "../fake-slack.mjs";
import { seedDocHtml, test } from "../harness.mjs";

const DESKTOP = { width: 1440, height: 900 };
const MEDIUM_1024 = { width: 1024, height: 768 };
const MEDIUM_834 = { width: 834, height: 1080 };
const MOBILE = { width: 390, height: 844 };
const CREDIT = 2_500;
const PROOF_DIR = process.env.WAKA_PROOF_DIR || "";

const hoursFromNow = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

const sse = (...parts) =>
  [...parts.map((part) => JSON.stringify(part)), "[DONE]"].map((part) => `data: ${part}\n\n`).join("");

const answerButtons = (id, labels) =>
  `\n\n${labels.map((label, i) => `${i + 1}. ${label}`).join("\n")}\n\n<!--waka-answers:${encodeURIComponent(JSON.stringify([id, ...labels.map((_, i) => "o" + i)]))}-->`;

const questionText = (id, text, options) => text + answerButtons(id, options);

async function saveProof(t, page, filename, caption, { fullPage = false } = {}) {
  await t.screenshot(page, filename.replace(/\.png$/, ""), { caption, fullPage });
  if (PROOF_DIR) {
    await mkdir(PROOF_DIR, { recursive: true });
    await page.screenshot({ path: join(PROOF_DIR, filename), fullPage });
  }
}

async function assertNoOverflow(t, page, label) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  t.assert.ok(fits, `${label}: horizontal overflow detected`);
}

async function mountMockConversations(page, conversations, onAnswer) {
  const resolveConv = (raw) => {
    const key = String(raw || "chat").split(":").at(-1);
    return conversations.get(key) ?? conversations.set(key, { messages: [] }).get(key);
  };

  await page.route("**/eve/v1/web**", async (route) => {
    const req = route.request();
    const posted = req.method() === "POST" ? req.postDataJSON() : null;
    const convKey = posted?.id ?? new URL(req.url()).searchParams.get("conversation") ?? "chat";
    const conv = resolveConv(convKey);

    if (!posted) {
      return route.fulfill({ json: { messages: conv.messages } });
    }

    const userMsg = posted.messages.at(-1);
    const said = userMsg.parts.filter((p) => p.type === "text").map((p) => p.text).join("");
    conv.messages.push({ ...userMsg, metadata: { at: new Date().toISOString() } });
    const replyText = await onAnswer({ said, convKey: String(convKey).split(":").at(-1), conv });
    const replyId = `reply:${encodeURIComponent(userMsg.id)}:${conv.messages.length}`;
    if (replyText) {
      conv.messages.push({
        id: replyId,
        role: "assistant",
        parts: [{ type: "text", text: replyText }],
        metadata: { at: new Date().toISOString() },
      });
    }
    await route.fulfill({
      headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
      body: sse(
        { type: "start", messageId: replyId },
        ...(replyText
          ? [
              { type: "text-start", id: "t" },
              { type: "text-delta", id: "t", delta: replyText },
              { type: "text-end", id: "t" },
            ]
          : []),
        { type: "finish" },
      ),
    });
  });
}

test("unified goals side chat: coexistence, highlight parity, permissions, legacy links, breakpoints, and answer flow", async (t) => {
  const ada = await t.user("陈明");
  const team = await t.team(ada, "北极星团队");
  await t.query(
    `INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
     VALUES ($1, $2, 'starter', 10000000, 10000000)`,
    [randomUUID(), team.id],
  );
  const bob = await t.member(ada, team, "许宁");
  const lin = await t.member(ada, team, "林悦");
  await t.query(`UPDATE "user" SET locale = 'zh', "timeZone" = 'Asia/Shanghai', "emailVerified" = true WHERE id = ANY($1::text[])`, [
    [ada.userId, bob.userId, lin.userId],
  ]);

  const memberIdOf = async (user) =>
    (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const members = new Map([
    [ada, await memberIdOf(ada)],
    [bob, await memberIdOf(bob)],
    [lin, await memberIdOf(lin)],
  ]);

  const slackTeamId = "TSIDE" + randomUUID().slice(0, 8).toUpperCase();
  const fakeSlack = await startFakeSlack({
    teamId: slackTeamId,
    handleRequest: async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const fields = new URLSearchParams(body);
      const channel = fields.get("channel");
      const email = fields.get("email");
      const answers = {
        "conversations.info": channel === "CSALES" && {
          channel: { id: "CSALES", name: "销售", is_channel: true, is_private: false, is_shared: false, is_member: true },
        },
        "conversations.members": { members: ["UBOT", "U:" + ada.email, "U:" + bob.email] },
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
  let slackSeq = 0;
  async function seedGoal(
    user,
    { title, channel = null, status = "active", board, next = null, visibility = "personal", createdHoursAgo = 12, participants = [] },
  ) {
    const chatId = randomUUID();
    const id = randomUUID();
    const conv = `goal-${randomUUID().replaceAll("-", "")}`;
    const isSlack = Boolean(channel);
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [
        chatId,
        team.id,
        isSlack ? "slack" : "web",
        isSlack ? `${channel}:1700000000.${String(++slackSeq).padStart(6, "0")}` : `web:${members.get(user)}:${conv}`,
        isSlack && !channel.startsWith("D") ? "group" : "p2p",
        members.get(user),
      ],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
        kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'once',date_trunc('minute',now()),'conversation','Asia/Shanghai',now()-$12*interval '1 hour',now()-$13*interval '1 minute')`,
      [id, team.id, user.userId, chatId, title, board.doneWhen ?? title, 500 * CREDIT, JSON.stringify({ log: [], ...board }), status, next, visibility, createdHoursAgo, ++seq],
    );
    for (const person of participants) {
      await t.query(
        'INSERT INTO chat_participant ("organizationId","chatId","memberId") VALUES ($1,$2,$3)',
        [team.id, chatId, members.get(person)],
      );
    }
    return { id, conv };
  }

  // 1. Web-initiated waiting goal (for E14, C3, C4, D5, video demo, legacy link)
  const webWaiting = await seedGoal(ada, {
    title: "约 10 场客户访谈",
    createdHoursAgo: 48,
    next: hoursFromNow(6),
    board: {
      doneWhen: "月底前完成 10 场客户访谈",
      plan: [
        { step: "整理客户名单", done: true },
        { step: "发出首批邀请", done: true },
        { step: "约齐剩余访谈", done: false },
      ],
      progress: "已约好 4 / 10 场",
      waitingFor: "Robin 只有周六有空",
      waitingSince: hoursFromNow(-2),
      log: [
        { at: hoursFromNow(-24), text: "更新了 [访谈安排](/p/" + doc.id + ")" },
        { at: hoursFromNow(-6), text: "约好 2 场：Mina 1 月 8 日，陈立 1 月 12 日" },
      ],
    },
  });

  // 2. Web-initiated goal with existing history, org-visible (for E29, Modal A + Chat B, non-owner read-only)
  const webShared = await seedGoal(ada, {
    title: "跟进 4 封没回的报价",
    visibility: "org",
    createdHoursAgo: 36,
    next: hoursFromNow(12),
    board: {
      doneWhen: "4 家客户全部明确答复",
      plan: [
        { step: "发首轮跟进", done: true },
        { step: "确认报价方案", done: false },
      ],
      progress: "2 / 4 家已答复",
      log: [{ at: hoursFromNow(-10), text: "已有 2 家客户回复报价" }],
    },
  });

  // 3. Web-initiated goal with NO conversation messages yet (C8 empty state)
  const webEmpty = await seedGoal(ada, {
    title: "整理 Q1 客户续费清单",
    createdHoursAgo: 18,
    next: hoursFromNow(24),
    board: {
      doneWhen: "完成 Q1 续费清单整理",
      plan: [{ step: "拉取续费账号", done: false }],
      progress: "准备开始整理",
    },
  });

  // 4. Slack-initiated goal in #销售 (Q14, screen 31)
  const slackGoal = await seedGoal(ada, {
    title: "客户案例采访汇总",
    channel: "CSALES",
    visibility: "org",
    createdHoursAgo: 30,
    next: hoursFromNow(8),
    board: {
      doneWhen: "汇总 5 篇客户采访",
      plan: [{ step: "在频道收集名单", done: false }],
      progress: "已收集 2 / 5 篇",
      waitingFor: "先联系哪家客户",
      waitingSince: hoursFromNow(-4),
    },
  });

  // 5. Teams-initiated goal (non-web without permalink -> stays on /goals/{id}, not side chat)
  const teamsGoal = await seedGoal(ada, {
    title: "Teams 渠道周报跟进",
    createdHoursAgo: 20,
    next: hoursFromNow(10),
    board: {
      doneWhen: "每周收集 Teams 周报",
      plan: [{ step: "提醒负责人提交", done: false }],
      progress: "等待 Teams 反馈",
      postTo: JSON.stringify({
        teamsConnectionId: "conn-1",
        teamsTenantId: "tenant-1",
        teamsUserId: "29:user",
        teamsAadObjectId: "aad-1",
        teamsConversationType: "channel",
        teamsConversationId: "19:room@thread.v2;messageid=root",
        teamsReplyToId: "root",
      }),
    },
  });

  // Seed in-memory mock conversations per web goal
  const waitingQuestionId = "reply::waiting-saturday";
  const conversations = new Map([
    [
      webWaiting.conv,
      {
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [{ type: "text", text: "帮我在月底前约到 10 场客户访谈" }],
            metadata: { at: hoursFromNow(-47) },
          },
          {
            id: "a1",
            role: "assistant",
            parts: [{ type: "text", text: "已发出第一批 12 封邀请，有人回信我就约时间。" }],
            metadata: { at: hoursFromNow(-46) },
          },
          {
            id: waitingQuestionId,
            role: "assistant",
            parts: [
              {
                type: "text",
                text: questionText("sat", "约好 4 场了。Robin（山谷咖啡）只有 1 月 9 日（周六）14:00 有空，要约吗？", ["约周六", "问问下周"]),
              },
            ],
            metadata: { at: hoursFromNow(-2) },
          },
        ],
      },
    ],
    [
      webShared.conv,
      {
        messages: [
          {
            id: "su1",
            role: "user",
            parts: [{ type: "text", text: "帮我跟进 4 封还没回的报价邮件" }],
            metadata: { at: hoursFromNow(-35) },
          },
          {
            id: "sa1",
            role: "assistant",
            parts: [{ type: "text", text: "已经发出首轮跟进邮件，目前 2 家已答复，其余 2 家还在等回复。" }],
            metadata: { at: hoursFromNow(-10) },
          },
        ],
      },
    ],
    [webEmpty.conv, { messages: [] }],
  ]);

  const web = await t.stack.startWeb("unified-goals-side-chat", {
    ...fakeSlack.env,
    WAKA_FLAG_UNIFIED_GOALS: "1",
    WAKA_FLAG_ACTIVITY: "1",
    WAKA_FLAG_WEB_GOALS: "1",
    WAKA_BILLING: "1",
  });

  try {
    const page = await t.page(ada, { viewport: DESKTOP, timezoneId: "Asia/Shanghai", locale: "zh-CN" });

    // Connect fake Slack so Slack permalinks resolve
    await page.goto(`${web.url}/channels`);
    await page.getByRole("link", { name: /连接 Slack|添加到 Slack|Add to Slack/ }).first().click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow" }).click();
    await page.waitForURL("**/channels**", { timeout: 60_000 });

    const onAnswer = async ({ said, convKey }) => {
      if (convKey === webWaiting.conv && (said.includes("约周六") || said.includes("可以"))) {
        await t.query(
          `UPDATE reminder
             SET board = jsonb_set(board - 'waitingFor' - 'waitingSince', '{progress}', '"已约好 5 / 10 场"')
           WHERE id = $1`,
          [webWaiting.id],
        );
        return "好的，已经帮你在 1 月 9 日（周六）14:00 约好了 Robin。";
      }
      return "收到，我已经记下来了。";
    };
    await mountMockConversations(page, conversations, onAnswer);

    // ---- 1. Before state (clean list at 1440 & 390) + measure C2 baseline ----
    await page.goto(`${web.url}/goals`);
    const waitingRowBtn = page.locator(`[data-goal-row-key="goal:${webWaiting.id}"]`);
    const sharedRowBtn = page.locator(`[data-goal-row-key="goal:${webShared.id}"]`);
    const emptyRowBtn = page.locator(`[data-goal-row-key="goal:${webEmpty.id}"]`);
    await waitingRowBtn.waitFor({ timeout: 60_000 });
    await assertNoOverflow(t, page, "desktop-before");
    await saveProof(t, page, "01-before-desktop-1440.png", "改前：目标列表（桌面 1440，未打开右侧栏）");

    const beforeRect = await page.evaluate((id) => {
      const h1 = document.querySelector("h1")?.getBoundingClientRect();
      const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`)?.getBoundingClientRect();
      return { h1Left: Math.round(h1.left), h1Top: Math.round(h1.top), rowLeft: Math.round(row.left), rowTop: Math.round(row.top) };
    }, webWaiting.id);

    // ---- 2. E29 & C2 & E8: Open side chat directly from row ··· -> 讨论 ----
    const sharedLi = sharedRowBtn.locator("xpath=ancestor::li[1]");
    await sharedLi.hover();
    await sharedLi.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "讨论", exact: true }).click();

    const sideChat = page.locator('[data-slot="goals-side-chat"]');
    await sideChat.waitFor({ timeout: 30_000 });
    await sideChat.getByText("已经发出首轮跟进邮件").waitFor({ timeout: 30_000 });
    t.assert.equal(await sideChat.getByText("Robin（山谷咖啡）").count(), 0, "E29: only the selected goal's conversation is shown");
    await sideChat.getByText("跟进 4 封没回的报价").waitFor();
    await sideChat.getByText("全团队能看到").waitFor();
    t.assert.equal(await sideChat.getByRole("button", { name: "关闭聊天" }).count(), 1, "C8: desktop header has Close button");
    t.assert.equal(await sideChat.getByRole("button", { name: "返回" }).count(), 0, "C8: desktop header has no Back button");

    // Check C1 width (~40% of 1440 = 576, within 400..680)
    const chatBox = await sideChat.boundingBox();
    t.assert.ok(chatBox && chatBox.width >= 400 && chatBox.width <= 680, `C1: side chat width ${chatBox?.width} within 400–680px`);
    t.assert.ok(Math.abs(chatBox.width - 1440 * 0.4) <= 2, `C1: side chat width ${chatBox.width} is ~40% of 1440`);

    // Check C2: left content did NOT shift when right panel opened
    const openRect = await page.evaluate((id) => {
      const h1 = document.querySelector("h1")?.getBoundingClientRect();
      const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`)?.getBoundingClientRect();
      return { h1Left: Math.round(h1.left), h1Top: Math.round(h1.top), rowLeft: Math.round(row.left), rowTop: Math.round(row.top) };
    }, webWaiting.id);
    t.assert.deepEqual(openRect, beforeRect, "C2: left heading and row position unchanged when side chat opens");
    t.assert.equal(await sharedLi.getAttribute("data-side-chat-active"), "true", "L5: active side-chat row stays highlighted");
    await assertNoOverflow(t, page, "desktop-side-only");
    await saveProof(t, page, "02-side-chat-only-1440.png", "右侧单独开着：只看当前目标的对话，标题和可见范围在顶部，左侧未移位");

    // ---- 3. Modal A + Side Chat B: no draft leak, separate state, Discuss visible for A ----
    const sideTextarea = sideChat.locator('textarea[name="message"]');
    await sideTextarea.fill("报价草稿不要串到别的目标");
    t.assert.equal(await sideTextarea.inputValue(), "报价草稿不要串到别的目标");

    await waitingRowBtn.click();
    const modal = page.getByRole("dialog");
    await modal.waitFor({ timeout: 30_000 });
    await modal.getByRole("heading", { name: "约 10 场客户访谈" }).waitFor();
    t.assert.equal(await modal.getByRole("button", { name: "讨论", exact: true }).count(), 1, "Modal A shows Discuss when Side Chat is showing Goal B");
    t.assert.equal(await sharedLi.getAttribute("data-side-chat-active"), "true", "Row B stays highlighted while Side Chat shows B");

    // Click Discuss on Modal A -> Side Chat switches to Goal A, composer draft is cleared, Modal A hides Discuss
    await modal.getByRole("button", { name: "讨论", exact: true }).click();
    await sideChat.getByText("Robin（山谷咖啡）").waitFor({ timeout: 30_000 });
    t.assert.equal(await sideChat.locator('textarea[name="message"]').inputValue(), "", "Switching side chat to Goal A clears unsent draft from Goal B");
    t.assert.equal(await modal.getByRole("button", { name: "讨论", exact: true }).count(), 0, "D5: Discuss hidden once Goal A chat is open");
    // D4: Waiting prompt appears only in the banner above, never duplicated in the modal's Activity log
    const modalActivitySection = modal.locator("section").filter({ has: page.getByRole("heading", { name: "动态" }) });
    await modalActivitySection.waitFor({ timeout: 10_000 });
    t.assert.equal(await modalActivitySection.getByText(/等你回答.*Robin 只有周六有空/).count(), 0, "D4: modal Activity log does not duplicate waiting hint");
    await saveProof(t, page, "03-modal-plus-side-chat-1440.png", "弹层加右侧同时开着：左侧含菜单被遮罩，弹层隐藏「讨论」，右侧可交互");

    // Verify D5 backdrop bounds (covers sidebar x=0..88 and stops at side chat left edge)
    const layerCheck = await page.evaluate(() => {
      const backdrop = document.querySelector('[data-slot="dialog-overlay"]')?.getBoundingClientRect();
      const chat = document.querySelector('[data-slot="goals-side-chat"]')?.getBoundingClientRect();
      return {
        backdropLeft: backdrop?.left,
        backdropRight: backdrop?.right,
        chatLeft: chat?.left,
      };
    });
    t.assert.equal(Math.round(layerCheck.backdropLeft), 0, "D5: backdrop covers from viewport left (including sidebar)");
    t.assert.ok(layerCheck.backdropRight <= layerCheck.chatLeft + 1, "D5: backdrop does not cover right side chat");

    // Close modal with Esc -> side chat stays open, focus returns to originating row (D5)
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached", timeout: 15_000 });
    t.assert.equal(await sideChat.isVisible(), true, "D5: Esc closes modal while leaving side chat open");
    t.assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("data-goal-row-key")),
      `goal:${webWaiting.id}`,
      "D5: Esc returns focus to originating goal row",
    );

    // Close side chat -> focus returns to row and left content matches beforeRect (C2, E8)
    await sideChat.getByRole("button", { name: "关闭聊天" }).click();
    await sideChat.waitFor({ state: "detached", timeout: 15_000 });
    const closedRect = await page.evaluate((id) => {
      const h1 = document.querySelector("h1")?.getBoundingClientRect();
      const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`)?.getBoundingClientRect();
      return { h1Left: Math.round(h1.left), h1Top: Math.round(h1.top), rowLeft: Math.round(row.left), rowTop: Math.round(row.top) };
    }, webWaiting.id);
    t.assert.deepEqual(closedRect, beforeRect, "C2/E8: left content unchanged after closing side chat");
    t.assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("data-goal-row-key")),
      `goal:${webWaiting.id}`,
      "E8: closing side chat restores focus to originating row",
    );

    // ---- 3b. Modal non-remount & scroll preservation when toggling side chat open/closed ----
    await page.setViewportSize({ width: 1440, height: 520 });
    await waitingRowBtn.click();
    await modal.waitFor({ timeout: 30_000 });
    await modal.getByRole("heading", { name: "约 10 场客户访谈" }).waitFor();
    await modal.getByText("约好 2 场：Mina 1 月 8 日").waitFor();
    // Wait for the initial open entrance animation (100ms) to finish before monitoring for replays.
    await page.waitForTimeout(250);
    const modalBaseline = await page.evaluate(async () => {
      const dialog = document.querySelector('[role="dialog"]');
      const overlay = document.querySelector('[data-slot="dialog-overlay"]');
      const body = dialog?.querySelector(".overflow-y-auto");
      if (!dialog || !body) return null;
      await Promise.all([
        ...dialog.getAnimations().map((a) => a.finished.catch(() => undefined)),
        ...(overlay ? overlay.getAnimations().map((a) => a.finished.catch(() => undefined)) : []),
      ]);
      const scrollable = body.scrollHeight - body.clientHeight;
      const targetScroll = Math.floor(scrollable / 2);
      body.scrollTop = targetScroll;
      window.__goalModalNode = dialog;
      window.__goalModalAnimReplays = [];
      const onAnim = (event) => {
        if (event.target === dialog || event.target?.getAttribute?.("data-slot") === "dialog-overlay") {
          window.__goalModalAnimReplays.push(`${event.target.getAttribute("data-slot")}:${event.animationName}`);
        }
      };
      document.addEventListener("animationstart", onAnim, true);
      window.__goalModalCleanup = () => document.removeEventListener("animationstart", onAnim, true);
      return { scrollable, scrollTop: body.scrollTop };
    });
    t.assert.ok(modalBaseline && modalBaseline.scrollable > 50, `Modal body must be scrollable (${modalBaseline?.scrollable}px)`);
    t.assert.ok(modalBaseline.scrollTop > 20, `Modal body scrolled to middle (${modalBaseline.scrollTop}px)`);

    // Click Discuss -> side chat opens while modal stays the exact same DOM node with unchanged scrollTop & no animation replay
    await modal.getByRole("button", { name: "讨论", exact: true }).click();
    await sideChat.getByText("Robin（山谷咖啡）").waitFor({ timeout: 30_000 });
    const afterOpen = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const body = dialog?.querySelector(".overflow-y-auto");
      return {
        sameNode: dialog === window.__goalModalNode,
        scrollTop: body?.scrollTop ?? -1,
        animReplays: [...(window.__goalModalAnimReplays ?? [])],
      };
    });
    t.assert.equal(afterOpen.sameNode, true, "Opening side chat must NOT remount GoalDetailModal DOM node");
    t.assert.ok(
      Math.abs(afterOpen.scrollTop - modalBaseline.scrollTop) <= 1,
      `Opening side chat must preserve modal scrollTop (${afterOpen.scrollTop} vs ${modalBaseline.scrollTop})`,
    );
    t.assert.deepEqual(afterOpen.animReplays, [], "Opening side chat must NOT replay modal entrance animation");

    // Close side chat -> modal stays open, exact same DOM node, unchanged scrollTop, no animation replay
    await sideChat.getByRole("button", { name: "关闭聊天" }).click();
    await sideChat.waitFor({ state: "detached", timeout: 15_000 });
    const afterClose = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const body = dialog?.querySelector(".overflow-y-auto");
      window.__goalModalCleanup?.();
      return {
        sameNode: dialog === window.__goalModalNode,
        scrollTop: body?.scrollTop ?? -1,
        animReplays: [...(window.__goalModalAnimReplays ?? [])],
      };
    });
    t.assert.equal(afterClose.sameNode, true, "Closing side chat must NOT remount GoalDetailModal DOM node");
    t.assert.ok(
      Math.abs(afterClose.scrollTop - modalBaseline.scrollTop) <= 1,
      `Closing side chat must preserve modal scrollTop (${afterClose.scrollTop} vs ${modalBaseline.scrollTop})`,
    );
    t.assert.deepEqual(afterClose.animReplays, [], "Closing side chat must NOT replay modal entrance animation");
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached", timeout: 15_000 });
    await page.setViewportSize(DESKTOP);

    // ---- 4. Empty conversation copy (C8) ----
    const emptyLi = emptyRowBtn.locator("xpath=ancestor::li[1]");
    await emptyLi.hover();
    await emptyLi.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "讨论", exact: true }).click();
    await sideChat.getByText("还没有聊过这个目标").waitFor({ timeout: 30_000 });
    await saveProof(t, page, "04-empty-chat-1440.png", "没聊过：右侧显示「还没有聊过这个目标」");
    await sideChat.getByRole("button", { name: "关闭聊天" }).click();
    await sideChat.waitFor({ state: "detached" });

    // ---- 5. Slack origin boundary (Q14, screen 31) & Teams non-web preservation ----
    const slackRowBtn = page.locator(`[data-goal-row-key="goal:${slackGoal.id}"]`);
    await slackRowBtn.click();
    await modal.waitFor({ timeout: 30_000 });
    const slackDiscussLink = modal.getByRole("link", { name: /去 Slack 讨论/ });
    await slackDiscussLink.waitFor();
    t.assert.match((await slackDiscussLink.getAttribute("href")) ?? "", /^https:\/\/northstar\.slack\.com\/archives\/CSALES\//);
    const slackWaitingLink = modal.getByRole("link", { name: /去 Slack/ }).last();
    t.assert.match((await slackWaitingLink.getAttribute("href")) ?? "", /^https:\/\/northstar\.slack\.com\/archives\/CSALES\//);
    t.assert.equal(await sideChat.count(), 0, "Q14: Slack goal never opens right side chat");
    await saveProof(t, page, "05-slack-goal-1440.png", "来自 Slack：弹层显示「去 Slack 讨论」与「去 Slack」，不在右侧打开");
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached" });

    const teamsRowBtn = page.locator(`[data-goal-row-key="goal:${teamsGoal.id}"]`);
    await teamsRowBtn.click();
    await modal.waitFor({ timeout: 30_000 });
    const teamsDiscussLink = modal.getByRole("link", { name: "讨论", exact: true });
    t.assert.equal(await teamsDiscussLink.getAttribute("href"), `/goals/${teamsGoal.id}`, "Teams goal keeps /goals/{id} link instead of side chat");
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached" });

    // ---- 6. E14: Modal waiting hint vs Activity -> identical highlighted message + composer focus ----
    await waitingRowBtn.click();
    await modal.waitFor({ timeout: 30_000 });
    await modal.getByRole("button", { name: /等你回答.*Robin 只有周六有空/ }).click();
    await sideChat.waitFor({ timeout: 30_000 });
    const highlightedFromModal = sideChat.locator('[data-highlighted="true"]');
    await highlightedFromModal.waitFor({ timeout: 30_000 });
    const modalHighlightedId = await highlightedFromModal.getAttribute("data-message-id");
    t.assert.equal(modalHighlightedId, waitingQuestionId, "C3: waiting question is highlighted");
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "message", { timeout: 10_000 });
    await saveProof(t, page, "06-waiting-highlight-1440.png", "等你回答高亮：滚动到提问并高亮，光标在输入框，弹层保持打开");

    // Navigate to Activity and enter the exact same waiting question (E14)
    await page.goto(`${web.url}/activity`);
    const activityLink = page.getByRole("link", { name: /Robin 只有周六有空/ }).first();
    await activityLink.waitFor({ timeout: 60_000 });
    t.assert.equal(await activityLink.getAttribute("href"), `/goals?chat=${webWaiting.id}&focus=waiting`);
    await activityLink.click();
    await page.waitForURL(`**/goals?chat=${webWaiting.id}&focus=waiting`, { timeout: 30_000 });
    await sideChat.locator('[data-highlighted="true"]').waitFor({ timeout: 30_000 });
    const activityHighlightedId = await sideChat.locator('[data-highlighted="true"]').getAttribute("data-message-id");
    t.assert.equal(activityHighlightedId, modalHighlightedId, "E14: modal and Activity land on the exact same waiting message");
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "message", { timeout: 10_000 });

    // ---- 7. Medium viewports (834 & 1024) -> full-screen takeover with top-left Back ----
    await page.setViewportSize(MEDIUM_1024);
    await page.locator('[data-slot="goals-side-chat"][data-mode="fullscreen"]').waitFor({ timeout: 10_000 });
    t.assert.equal(await sideChat.getAttribute("data-mode"), "fullscreen", "1024px uses full-screen mode");
    await sideChat.getByRole("button", { name: "返回" }).waitFor();
    await assertNoOverflow(t, page, "medium-1024");
    await saveProof(t, page, "07-medium-1024.png", "中等宽度 1024：右侧占满整页，左上角返回");

    await page.setViewportSize(MEDIUM_834);
    await page.locator('[data-slot="goals-side-chat"][data-mode="fullscreen"]').waitFor({ timeout: 10_000 });
    t.assert.equal(await sideChat.getAttribute("data-mode"), "fullscreen", "834px uses full-screen mode");
    await assertNoOverflow(t, page, "medium-834");
    await saveProof(t, page, "08-medium-834.png", "中等宽度 834：右侧占满整页，左上角返回");

    // ---- 8. Legacy link /goals/{id}?from=email -> modal + side chat + preserved params ----
    await page.setViewportSize(DESKTOP);
    await page.goto(`${web.url}/goals/${webWaiting.id}?from=email`);
    await page.waitForURL(
      (url) =>
        url.pathname === "/goals" &&
        url.searchParams.get("from") === "email" &&
        url.searchParams.get("goal") === webWaiting.id &&
        url.searchParams.get("chat") === webWaiting.id &&
        url.searchParams.get("focus") === "waiting",
      { timeout: 60_000 },
    );
    await modal.waitFor({ timeout: 30_000 });
    await sideChat.locator('[data-highlighted="true"]').waitFor({ timeout: 30_000 });

    // ---- 9. Permissions: colleague org-visible read-only & private goal neutral 404 ----
    const bobPage = await t.page(bob, { viewport: DESKTOP, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
    await mountMockConversations(bobPage, conversations, onAnswer);
    await bobPage.goto(`${web.url}/goals?tab=team`);
    await bobPage.locator(`[data-goal-row-key="goal:${webShared.id}"]`).click({ timeout: 60_000 });
    await bobPage.getByRole("dialog").getByRole("button", { name: "讨论", exact: true }).click();
    const bobSideChat = bobPage.locator('[data-slot="goals-side-chat"]');
    await bobSideChat.getByText("已经发出首轮跟进邮件").waitFor({ timeout: 30_000 });
    t.assert.equal(await bobSideChat.locator('textarea[name="message"]').count(), 0, "Org-visible non-owner can read but cannot write");

    // Unauthorized private goal via /goals/{id} and /goals?chat={id} -> neutral not found
    await bobPage.goto(`${web.url}/goals/${webWaiting.id}`);
    await bobPage.getByText(/找不到这个目标|Goal not found/).waitFor({ timeout: 30_000 });
    await bobPage.goto(`${web.url}/goals?chat=${webWaiting.id}`);
    await bobPage.locator('[data-slot="goals-side-chat"]').getByText(/找不到这个目标|Goal not found/).waitFor({ timeout: 30_000 });

    // ---- 10. Mobile 390 screenshots + browser Back order (side chat first, then modal) ----
    const phone = await t.page(ada, { viewport: MOBILE, touch: true, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
    await mountMockConversations(phone, conversations, onAnswer);
    await phone.goto(`${web.url}/goals`);
    await phone.locator(`[data-goal-row-key="goal:${webWaiting.id}"]`).waitFor({ timeout: 60_000 });
    await assertNoOverflow(t, phone, "mobile-before");
    await saveProof(t, phone, "09-before-mobile-390.png", "改前：目标列表（手机 390）");

    // Mobile: open Slack goal modal
    await phone.locator(`[data-goal-row-key="goal:${slackGoal.id}"]`).click();
    await phone.getByRole("dialog").getByRole("link", { name: /去 Slack 讨论/ }).waitFor({ timeout: 30_000 });
    await assertNoOverflow(t, phone, "mobile-slack");
    await saveProof(t, phone, "10-slack-goal-mobile-390.png", "来自 Slack（手机 390）");
    await phone.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await phone.getByRole("dialog").waitFor({ state: "detached" });

    // Mobile: empty chat
    await phone.locator(`[data-goal-row-key="goal:${webEmpty.id}"]`).click();
    await phone.getByRole("dialog").getByRole("button", { name: "讨论", exact: true }).click();
    const phoneChat = phone.locator('[data-slot="goals-side-chat"]');
    await phoneChat.getByText("还没有聊过这个目标").waitFor({ timeout: 30_000 });
    await assertNoOverflow(t, phone, "mobile-empty-chat");
    await saveProof(t, phone, "11-empty-chat-mobile-390.png", "没聊过（手机 390，占满整页，左上角返回）");
    await phoneChat.getByRole("button", { name: "返回" }).click();
    await phoneChat.waitFor({ state: "detached" });
    await phone.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await phone.getByRole("dialog").waitFor({ state: "detached" });

    // Mobile: open waiting goal modal -> click waiting prompt -> full-screen highlighted chat -> browser Back closes chat first, then modal!
    await phone.locator(`[data-goal-row-key="goal:${webWaiting.id}"]`).click();
    await phone.getByRole("dialog").getByRole("button", { name: /等你回答.*Robin 只有周六有空/ }).click();
    await phoneChat.locator('[data-highlighted="true"]').waitFor({ timeout: 30_000 });
    const phoneBox = await phoneChat.boundingBox();
    t.assert.ok(phoneBox && Math.round(phoneBox.width) === 390, `C10: mobile side chat fills viewport width (${phoneBox?.width})`);
    // Verify bottom toast (if visible) does not overlap the mobile composer
    const toastOverlap = await phone.evaluate(() => {
      const composer = document.querySelector('[data-slot="goals-side-chat"] form')?.getBoundingClientRect();
      const toastEl = document.querySelector('[data-sonner-toast]')?.getBoundingClientRect();
      if (!composer || !toastEl || toastEl.height === 0) return false;
      return toastEl.bottom > composer.top && toastEl.top < composer.bottom;
    });
    t.assert.equal(toastOverlap, false, "Mobile bottom toast must not cover the side chat composer");
    await assertNoOverflow(t, phone, "mobile-waiting-chat");
    await saveProof(t, phone, "12-waiting-highlight-mobile-390.png", "等你回答高亮（手机 390，占满整页）");

    // Browser Back #1: closes side chat, modal remains open
    await phone.goBack();
    await phoneChat.waitFor({ state: "detached", timeout: 15_000 });
    t.assert.equal(await phone.getByRole("dialog").isVisible(), true, "C10: first Back closes side chat and returns to goal modal");
    // Browser Back #2: closes modal, returns to goals list
    await phone.goBack();
    await phone.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });

    // ---- 11. Continuous Video Recording: Modal waiting hint -> click option -> waiting disappears -> close ----
    const demoPage = await t.page(ada, {
      viewport: DESKTOP,
      timezoneId: "Asia/Shanghai",
      locale: "zh-CN",
      ...(PROOF_DIR ? { recordVideo: { dir: PROOF_DIR, size: DESKTOP } } : {}),
    });
    await mountMockConversations(demoPage, conversations, onAnswer);
    await demoPage.goto(`${web.url}/goals`);
    await demoPage.locator(`[data-goal-row-key="goal:${webWaiting.id}"]`).click({ timeout: 60_000 });
    const demoModal = demoPage.getByRole("dialog");
    await demoModal.getByRole("button", { name: /等你回答.*Robin 只有周六有空/ }).waitFor({ timeout: 30_000 });
    await demoPage.waitForTimeout(400);
    await demoModal.getByRole("button", { name: /等你回答.*Robin 只有周六有空/ }).click();
    const demoChat = demoPage.locator('[data-slot="goals-side-chat"]');
    await demoChat.locator('[data-highlighted="true"]').waitFor({ timeout: 30_000 });
    await demoPage.waitForTimeout(500);

    // Click the option button inside side chat while modal stays open -> waiting hint in modal disappears & progress updates (C4)!
    await demoChat.getByRole("button", { name: "约周六" }).click();
    await demoChat.getByText("已经帮你在 1 月 9 日（周六）14:00 约好了 Robin").waitFor({ timeout: 30_000 });
    await demoModal.getByText("已约好 5 / 10 场").waitFor({ timeout: 30_000 });
    t.assert.equal(await demoModal.getByRole("button", { name: /等你回答/ }).count(), 0, "C4: waiting banner disappears from still-open modal after answering");
    t.assert.equal(await demoChat.locator('[data-highlighted="true"]').count(), 0, "Highlight clears once waiting question is answered");
    await demoPage.waitForTimeout(500);

    // Close modal via Esc, then close side chat
    await demoPage.keyboard.press("Escape");
    await demoModal.waitFor({ state: "detached", timeout: 15_000 });
    await demoPage.waitForTimeout(300);
    await demoChat.getByRole("button", { name: "关闭聊天" }).click();
    await demoChat.waitFor({ state: "detached", timeout: 15_000 });
    await demoPage.waitForTimeout(400);

    const video = demoPage.video();
    await demoPage.close();
    if (video && PROOF_DIR) {
      const videoPath = await video.path();
      await copyFile(videoPath, join(PROOF_DIR, "modal-answer-flow.webm"));
    }

    t.assert.deepEqual(
      [...page.errors, ...bobPage.errors, ...phone.errors].filter((e) => !/404/.test(e)),
      [],
      "no unexpected console/page errors",
    );
  } finally {
    await web.stop();
    await fakeSlack.close();
  }
}, { timeout: 420_000 });

test("unified goals side chat narrow (<1100px): title-to-detail, Esc stack, Tab/a11y isolation, and 1100px resize", async (t) => {
  const FIX1_DIR = process.env.WAKA_FIX1_PROOF_DIR || "";
  const ada = await t.user("陈明");
  const team = await t.team(ada, "北极星团队");
  await t.query(
    `INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
     VALUES ($1, $2, 'starter', 10000000, 10000000)`,
    [randomUUID(), team.id],
  );
  await t.query(`UPDATE "user" SET locale = 'zh', "timeZone" = 'Asia/Shanghai', "emailVerified" = true WHERE id = $1`, [ada.userId]);
  const memberId = (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, ada.userId]))[0].id;

  async function seedWebGoal(title, waitingFor = null) {
    const chatId = randomUUID();
    const id = randomUUID();
    const conv = `goal-${randomUUID().replaceAll("-", "")}`;
    await t.query(
      'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
      [chatId, team.id, "web", `web:${memberId}:${conv}`, "p2p", memberId],
    );
    await t.query(
      `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
        kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,'personal','once',date_trunc('minute',now()),'conversation','Asia/Shanghai',now()-interval '24 hour',now())`,
      [
        id,
        team.id,
        ada.userId,
        chatId,
        title,
        title,
        500 * CREDIT,
        JSON.stringify({
          doneWhen: title,
          plan: [{ step: "推进中", done: false }],
          progress: "进行中 1 / 2",
          ...(waitingFor ? { waitingFor, waitingSince: hoursFromNow(-2) } : {}),
          log: [{ at: hoursFromNow(-6), text: "已启动目标跟进" }],
        }),
        hoursFromNow(8),
      ],
    );
    return { id, conv };
  }

  const goalA = await seedWebGoal("跟进 4 封没回的报价");
  const goalB = await seedWebGoal("约 10 场客户访谈", "Robin 只有周六有空");
  const tableResult = "已完成华东门店核查，汇总如下：\n\n| 店名 | 城市 | 状态 |\n| --- | --- | --- |\n| 山谷咖啡 | 上海 | 已签约 |\n| 青岚烘焙 | 杭州 | 待回访 |";
  const doneGoalId = randomUUID();
  const doneChatId = randomUUID();
  const doneConv = `goal-${randomUUID().replaceAll("-", "")}`;
  await t.query(
    'INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
    [doneChatId, team.id, "web", `web:${memberId}:${doneConv}`, "p2p", memberId],
  );
  await t.query(
    `INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,
      kind,"localStart","contextMode","timeZone","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'completed',null,'personal','once',date_trunc('minute',now()),'conversation','Asia/Shanghai',now()-interval '24 hour',now()-interval '1 hour')`,
    [
      doneGoalId,
      team.id,
      ada.userId,
      doneChatId,
      "华东门店核查汇总",
      "核查华东重点门店签约情况",
      500 * CREDIT,
      JSON.stringify({
        doneWhen: "汇总华东重点门店状态",
        plan: [
          { step: "拉取门店名单", done: true },
          { step: "汇总签约状态", done: true },
        ],
        progress: "已完成 2 / 2",
        result: tableResult,
        log: [
          { at: hoursFromNow(-10), text: "开始汇总华东门店核查清单" },
          { at: hoursFromNow(-5), text: "核对了两家重点门店的签约进度" },
          { at: hoursFromNow(-1), text: tableResult },
        ],
      }),
    ],
  );

  const conversations = new Map([
    [
      goalA.conv,
      {
        messages: [
          { id: "a-u1", role: "user", parts: [{ type: "text", text: "帮我跟进 4 封报价" }], metadata: { at: hoursFromNow(-12) } },
          { id: "a-r1", role: "assistant", parts: [{ type: "text", text: "已发出首轮报价跟进邮件。" }], metadata: { at: hoursFromNow(-11) } },
        ],
      },
    ],
    [
      goalB.conv,
      {
        messages: [
          { id: "b-u1", role: "user", parts: [{ type: "text", text: "帮我约 10 场访谈" }], metadata: { at: hoursFromNow(-12) } },
          { id: "b-r1", role: "assistant", parts: [{ type: "text", text: "Robin 只有周六有空，要约吗？" }], metadata: { at: hoursFromNow(-2) } },
        ],
      },
    ],
  ]);

  let releaseHold = null;
  async function mountControllableConversations(page) {
    await page.route("**/eve/v1/web**", async (route) => {
      const req = route.request();
      const posted = req.method() === "POST" ? req.postDataJSON() : null;
      const convKey = String(posted?.id ?? new URL(req.url()).searchParams.get("conversation") ?? "chat").split(":").at(-1);
      const conv = conversations.get(convKey) ?? { messages: [] };
      if (!posted) {
        return route.fulfill({ json: { messages: conv.messages } });
      }
      const userMsg = posted.messages.at(-1);
      const said = userMsg.parts.filter((p) => p.type === "text").map((p) => p.text).join("");
      conv.messages.push({ ...userMsg, metadata: { at: new Date().toISOString() } });
      if (said.includes("hold-stream")) {
        await new Promise((resolve) => {
          releaseHold = resolve;
        });
      }
      const replyId = `reply:${encodeURIComponent(userMsg.id)}:${conv.messages.length}`;
      const replyText = "收到，已继续处理。";
      conv.messages.push({
        id: replyId,
        role: "assistant",
        parts: [{ type: "text", text: replyText }],
        metadata: { at: new Date().toISOString() },
      });
      await route.fulfill({
        headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
        body: sse(
          { type: "start", messageId: replyId },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: replyText },
          { type: "text-end", id: "t" },
          { type: "finish" },
        ),
      });
    });
  }

  async function saveFix1Proof(page, filename) {
    if (!FIX1_DIR) return;
    await page.waitForTimeout(180);
    await mkdir(FIX1_DIR, { recursive: true });
    await page.screenshot({ path: join(FIX1_DIR, filename) });
  }

  async function assertModalTopmostAtCenter(page, label) {
    const check = await page.evaluate(() => {
      const dialog = document.querySelector('[data-slot="dialog-content"][data-open]');
      if (!dialog) return { ok: false, reason: "missing dialog" };
      const rect = dialog.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + Math.min(rect.height / 2, 120));
      const hit = document.elementFromPoint(x, y);
      return {
        ok: Boolean(hit && dialog.contains(hit)),
        hitTag: hit?.tagName ?? null,
        hitSlot: hit?.closest?.("[data-slot]")?.getAttribute("data-slot") ?? null,
        sideChatPresent: Boolean(document.querySelector('[data-slot="goals-side-chat"]')),
      };
    });
    t.assert.equal(check.ok, true, `${label}: modal must be unobstructed at center (got ${JSON.stringify(check)})`);
  }

  const web = await t.stack.startWeb("unified-goals-side-chat-narrow", {
    WAKA_FLAG_UNIFIED_GOALS: "1",
    WAKA_FLAG_ACTIVITY: "1",
    WAKA_FLAG_WEB_GOALS: "1",
    WAKA_BILLING: "1",
  });

  try {
    for (const [label, viewport, touch] of [
      ["1024", MEDIUM_1024, false],
      ["390", MOBILE, true],
    ]) {
      const page = await t.page(ada, { viewport, touch, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
      await mountControllableConversations(page);

      // ---- ① List -> Chat -> Click Title -> Detail modal visible (unobstructed) -> Back & Discuss return to chat ----
      await page.goto(`${web.url}/goals`);
      const rowA = page.locator(`[data-goal-row-key="goal:${goalA.id}"]`);
      const rowB = page.locator(`[data-goal-row-key="goal:${goalB.id}"]`);
      await rowA.waitFor({ timeout: 60_000 });
      const sideChat = page.locator('[data-slot="goals-side-chat"][data-mode="fullscreen"]');
      const modal = page.locator('[data-slot="dialog-content"][data-open]');

      const liA = rowA.locator("xpath=ancestor::li[1]");
      if (!touch) await liA.hover();
      // A mouse click has no pointerdown in Firefox's touch emulation, and the menu needs one to stay open.
      const press = (target) => (touch ? target.tap() : target.click());
      await press(liA.getByRole("button", { name: "更多操作" }));
      await press(page.getByRole("menuitem", { name: "讨论", exact: true }));

      await sideChat.waitFor({ timeout: 30_000 });
      await sideChat.getByText("已发出首轮报价跟进邮件").waitFor({ timeout: 30_000 });

      // Click the header title button -> should switch cleanly to Goal Detail Modal (not buried under fullscreen chat)
      await sideChat.getByRole("button", { name: "打开目标详情" }).click();
      await modal.waitFor({ timeout: 15_000 });
      await modal.getByRole("heading", { name: "跟进 4 封没回的报价" }).waitFor({ timeout: 15_000 });
      await assertModalTopmostAtCenter(page, `${label} ① title-to-detail`);
      await saveFix1Proof(page, `${label}-01-title-to-detail.png`);

      // Return to chat via browser Back
      await page.goBack();
      await sideChat.waitFor({ timeout: 15_000 });
      await sideChat.getByText("已发出首轮报价跟进邮件").waitFor({ timeout: 15_000 });

      // Click title again -> return to chat via modal's Discuss button
      await sideChat.getByRole("button", { name: "打开目标详情" }).click();
      await modal.waitFor({ timeout: 15_000 });
      await assertModalTopmostAtCenter(page, `${label} ① title-to-detail-2`);
      await modal.getByRole("button", { name: "讨论", exact: true }).click();
      await sideChat.waitFor({ timeout: 15_000 });
      // Exit back to list
      await sideChat.getByRole("button", { name: "返回" }).click();
      await sideChat.waitFor({ state: "detached", timeout: 15_000 });
      await modal.getByRole("button", { name: "关闭" }).click();
      await modal.waitFor({ state: "detached", timeout: 15_000 });

      // ---- ② Detail -> Discuss -> Open menu -> Esc closes menu only -> Esc exits chat & focus in detail -> Esc closes detail & focus on row ----
      await rowB.click();
      await modal.waitFor({ timeout: 15_000 });
      await modal.getByRole("heading", { name: "约 10 场客户访谈" }).waitFor();
      await modal.getByRole("button", { name: "讨论", exact: true }).click();
      await sideChat.waitFor({ timeout: 15_000 });
      await sideChat.getByText("Robin 只有周六有空").waitFor({ timeout: 15_000 });

      // Trigger a streaming turn and open the real Base UI DropdownMenu (SendWhen) on top of fullscreen chat
      const textarea = sideChat.locator('textarea[name="message"]');
      await textarea.fill("hold-stream");
      await textarea.press("Enter");
      await textarea.fill("补充一句");
      const sendWhenBtn = sideChat.locator('button[aria-haspopup="menu"]');
      await sendWhenBtn.waitFor({ timeout: 15_000 });
      await sendWhenBtn.click();
      const openMenu = page.locator('[data-slot="dropdown-menu-content"][data-open]');
      await openMenu.waitFor({ timeout: 15_000 });
      await saveFix1Proof(page, `${label}-02-fullscreen-menu.png`);

      // Esc #1: closes ONLY the menu; fullscreen chat remains open
      await page.keyboard.press("Escape");
      await openMenu.waitFor({ state: "detached", timeout: 10_000 });
      t.assert.equal(await sideChat.isVisible(), true, `${label} ② Esc #1 must close menu only and keep chat open`);

      // Finish the held stream cleanly and clear draft
      releaseHold?.();
      releaseHold = null;
      await sideChat.getByText("收到，已继续处理。").waitFor({ timeout: 15_000 });
      await textarea.fill("");

      // ---- ③ Tab & screen-reader isolation while fullscreen chat is open ----
      const isolation = await page.evaluate((id) => {
        const isHiddenOrInert = (el) => Boolean(el && (el.closest("[inert]") || el.closest('[aria-hidden="true"]')));
        const row = document.querySelector(`[data-goal-row-key="goal:${id}"]`);
        const heading = document.querySelector("h1");
        const nav = document.querySelector("nav");
        const underlayDialog = document.querySelector('[data-slot="dialog-content"]');
        return {
          rowIsolated: isHiddenOrInert(row),
          headingIsolated: isHiddenOrInert(heading),
          navIsolated: nav ? isHiddenOrInert(nav) : true,
          underlayIsolated: isHiddenOrInert(underlayDialog),
        };
      }, goalB.id);
      t.assert.deepEqual(
        isolation,
        { rowIsolated: true, headingIsolated: true, navIsolated: true, underlayIsolated: true },
        `${label} ③ covered list/nav/modal must be inert/aria-hidden`,
      );

      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press("Tab");
        const insideChat = await page.evaluate(() => {
          const chat = document.querySelector('[data-slot="goals-side-chat"]');
          return Boolean(chat && document.activeElement && chat.contains(document.activeElement));
        });
        t.assert.equal(insideChat, true, `${label} ③ Tab #${i + 1} must stay inside fullscreen side chat`);
      }

      // ---- ④ Resize across 1100px back and forth without losing open chat or unsent draft ----
      if (label === "1024") {
        await textarea.fill("跨断点保留草稿");
        await page.setViewportSize(DESKTOP);
        const splitChat = page.locator('[data-slot="goals-side-chat"][data-mode="split"]');
        await splitChat.waitFor({ timeout: 10_000 });
        t.assert.equal(await splitChat.locator('textarea[name="message"]').inputValue(), "跨断点保留草稿", "④ resize 1024->1440 keeps open chat & draft");
        await assertModalTopmostAtCenter(page, "④ resize 1024->1440 modal visible beside split chat");

        await page.setViewportSize(MEDIUM_1024);
        await sideChat.waitFor({ timeout: 10_000 });
        t.assert.equal(await sideChat.locator('textarea[name="message"]').inputValue(), "跨断点保留草稿", "④ resize 1440->1024 keeps open chat & draft");
        await sideChat.locator('textarea[name="message"]').fill("");
      }

      // Esc #2: exits fullscreen chat; Goal Detail Modal becomes visible & receives focus
      await page.keyboard.press("Escape");
      await sideChat.waitFor({ state: "detached", timeout: 10_000 });
      await assertModalTopmostAtCenter(page, `${label} ② Esc #2 returns to visible detail modal`);
      const focusInModal = await page.evaluate(() => {
        const dialog = document.querySelector('[data-slot="dialog-content"][data-open]');
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
      });
      t.assert.equal(focusInModal, true, `${label} ② Esc #2 must return focus into detail modal`);
      // The list behind the modal is hidden from screen readers again, and is free once the modal closes.
      const listState = () => page.evaluate(() => {
        const list = document.querySelector("h1");
        return { hidden: Boolean(list?.closest('[aria-hidden="true"]')), inert: Boolean(list?.closest("[inert]")) };
      });
      t.assert.deepEqual(await listState(), { hidden: true, inert: false }, `${label} ② list behind the detail modal`);
      await saveFix1Proof(page, `${label}-03-after-esc-modal.png`);

      // Esc #3: closes Goal Detail Modal & restores focus to originating row
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "detached", timeout: 10_000 });
      const activeRowKey = await page.evaluate(() => document.activeElement?.getAttribute("data-goal-row-key"));
      t.assert.equal(activeRowKey, `goal:${goalB.id}`, `${label} ② Esc #3 must return focus to originating goal row`);
      t.assert.deepEqual(await listState(), { hidden: false, inert: false }, `${label} ② list after everything closed`);

      // Also verify ④ resize from 390 -> 1440 -> 390 when chat is open directly from list
      if (label === "390") {
        const liB = rowB.locator("xpath=ancestor::li[1]");
        await press(liB.getByRole("button", { name: "更多操作" }));
        await press(page.getByRole("menuitem", { name: "讨论", exact: true }));
        await sideChat.waitFor({ timeout: 15_000 });
        await sideChat.locator('textarea[name="message"]').fill("窄宽切换草稿");
        await page.setViewportSize(DESKTOP);
        const splitChat = page.locator('[data-slot="goals-side-chat"][data-mode="split"]');
        await splitChat.waitFor({ timeout: 10_000 });
        t.assert.equal(await splitChat.locator('textarea[name="message"]').inputValue(), "窄宽切换草稿", "④ resize 390->1440 keeps open chat & draft");
        await page.setViewportSize(MOBILE);
        await sideChat.waitFor({ timeout: 10_000 });
        t.assert.equal(await sideChat.locator('textarea[name="message"]').inputValue(), "窄宽切换草稿", "④ resize 1440->390 keeps open chat & draft");
        await sideChat.locator('textarea[name="message"]').fill("");
        // Esc with NO detail modal underneath -> exits chat and returns focus to originating row
        await page.keyboard.press("Escape");
        await sideChat.waitFor({ state: "detached", timeout: 10_000 });
        t.assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute("data-goal-row-key")),
          `goal:${goalB.id}`,
          "390 Esc from list-opened chat returns focus to originating goal row",
        );
      }

      t.assert.deepEqual(
        page.errors.filter((e) => !/404/.test(e)),
        [],
        `${label}: no unexpected page errors`,
      );
    }

    // ---- ⑤ Completed goal with Markdown table result at 1440px: no raw `|---` or result duplicate in Activity, shows completion line ----
    const desktopPage = await t.page(ada, { viewport: DESKTOP, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
    await desktopPage.goto(`${web.url}/goals?goal=${doneGoalId}`);
    const doneModal = desktopPage.locator('[data-slot="dialog-content"][data-open]');
    await doneModal.waitFor({ timeout: 30_000 });
    await doneModal.getByRole("heading", { name: "华东门店核查汇总" }).waitFor({ timeout: 15_000 });
    await doneModal.locator("table").getByText("山谷咖啡").waitFor({ timeout: 15_000 });
    const activitySection = doneModal.locator("section").filter({ has: desktopPage.getByRole("heading", { name: "动态" }) });
    await activitySection.waitFor({ timeout: 15_000 });
    const activityText = (await activitySection.textContent()) ?? "";
    t.assert.equal(activityText.includes("|---") || activityText.includes("| ---"), false, "⑤ modal Activity must not contain raw markdown table syntax");
    t.assert.equal(activityText.includes("已完成华东门店核查，汇总如下"), false, "⑤ modal Activity must not duplicate goal.result text");
    t.assert.match(activityText, /完成，用了/, "⑤ modal Activity must show completion line");
    t.assert.equal(activityText.includes("核对了两家重点门店的签约进度"), true, "⑤ modal Activity must preserve normal progress entries");
    t.assert.equal(activityText.includes("开始汇总华东门店核查清单"), true, "⑤ modal Activity must preserve earlier progress entries");
    await saveFix1Proof(desktopPage, "1440-completed-table-modal.png");
    t.assert.deepEqual(desktopPage.errors.filter((e) => !/404/.test(e)), [], "1440 completed modal: no unexpected page errors");
  } finally {
    releaseHold?.();
    await web.stop();
  }
}, { timeout: 300_000 });
