import {
  createReminder,
  editReminder,
  db,
  ensureChat,
  fileScopePrefix,
  readParts,
  refusedResultOf,
  resolveScheduledTarget,
  scheduledTriggerOf,
  requireRow,
  sha256Hex,
  tables,
  webConversationThreadId, webThreadId,
} from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { SessionStrandedError } from "eve/channels";
import { sessions } from "eve/server";
import { SessionNotActiveError } from "eve/sessions";
import type { DynamicContext, ToolContext } from "eve/tools";

import { turnSentContent } from "../../lib/api/reminders-api";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { readJob, startJob } from "../../lib/jobs";
import { languageInstruction } from "../instructions/language";
import { reminderTools } from "../tools/reminders";
import reportProblem from "../tools/report_problem";
import { fileSender } from "../tools/send_file";
import { answerScheduledBudget, closeScheduledBudget, expireScheduledBudgets, hasScheduledBudget, messageScheduledBudget, privateChatInput, scheduledBudgetId, showScheduledBudget, waitForScheduledBudget } from "./scheduled-budget";
import { turnMark } from "./turn-limits";
import { dispatchDueReminders, scheduledSessionAddress } from "./scheduled-run";
import { requireMember } from "./tool-support";
import { recordScheduledOutcome } from "./scheduled-result";
import { deliveryTurnEvents, settleWebScheduledRun } from "./web-scheduled";
import { memberAuth } from "./whatsapp-auth";

const sendFile = fileSender();

const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
const threadId = webThreadId(memberId);
const email = "web-schedule@example.test";
const identity = { orgId, userId, memberId };
const auth = memberAuth("waka-web", identity, { webThreadId: threadId });

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Web schedule test", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Web creator", email, locale: "pt-BR", timeZone: "UTC" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
  await db.delete(tables.user).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  await db.$client.end();
});

function languageFor(current: ReturnType<typeof memberAuth>) {
  return languageInstruction({ session: { auth: { current } }, memo: (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext);
}

test("ambiguous input keeps the conversation's language, then uses the team reply language, then the account locale", async () => {
  const fallback = "If the user's latest message has no clear language (only a file, image, link, number or emoji), "
    + "keep the language of the conversation so far. If that isn't clear either, reply in ";
  for (const [replyLanguage, language] of [["zh", "Simplified Chinese"], ["auto", "Brazilian Portuguese"], [null, "Brazilian Portuguese"]]) {
    await db.update(tables.organization).set({ replyLanguage }).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
    assert.equal((await languageFor(auth))?.content, fallback + language + ".");
  }
});

test("web chat offers the reminder tools and creates, lists, updates and cancels its own task", async () => {
  const session = { auth: { current: auth } };
  const ctx = { session, now: new Date(), memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext;
  const tools = await reminderTools(ctx);
  assert.ok(tools);
  const approval = tools.schedule_task.approval;
  assert.ok(approval && "prompt" in approval && typeof approval.prompt === "function");
  const prompt = approval.prompt({
    callId: "proposal", toolName: "schedule_task",
    input: { kind: "weekly", time: "09:00", weekdays: [4], title: "Estoque", instruction: "Verificar o estoque." },
  });
  assert.match(prompt, /Agendar “Estoque”[?][\s\S]*qui\./);
  assert.doesNotMatch(prompt, /\p{Script=Han}/u);
  const toolCtx = { session } as unknown as ToolContext;
  const approvedCtx = { ...toolCtx, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
  const created = await tools.schedule_task.execute({
    title: "Stock check", instruction: "Check inventory.", kind: "interval", everyMinutes: 60,
  }, approvedCtx);
  assert.ok("task" in created);
  assert.equal(created.task.destination, "Private Web chat with Waka");
  assert.equal(created.task.visibility, "personal");
  const list = async () => {
    const listed = await tools.list_scheduled_tasks.execute({}, toolCtx);
    assert.ok("tasks" in listed);
    return listed.tasks;
  };
  assert.deepEqual((await list()).map((task) => task.id), [created.task.id]);
  await tools.update_scheduled_task.execute({ id: created.task.id, status: "paused" }, toolCtx);
  assert.equal((await list())[0].status, "paused");
  const update = tools.update_scheduled_task.approval;
  assert.ok(update && "request" in update && typeof update.request === "function" && update.prompt);
  const input = { id: created.task.id, status: "active" as const };
  assert.equal(await update.request({ toolInput: input, session, callId: "resume" } as never), "user-approval");
  const resume = update.prompt({ input, callId: "resume", toolName: "update_scheduled_task" });
  assert.match(resume, /Próxima execução: .*\d\d:\d\d.*UTC/);
  assert.match(resume, /Destino: .*Waka.*web/);
  await tools.cancel_scheduled_task.execute({ id: created.task.id }, toolCtx);
  assert.deepEqual(await list(), []);
});

test("a member without a time zone schedules in the team's time zone, then UTC", async () => {
  await db.update(tables.user).set({ timeZone: null }).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  try {
    const session = { auth: { current: auth } };
    const ctx = { session, now: new Date(), memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext;
    const toolCtx = { session } as unknown as ToolContext;
    const approvedCtx = { ...toolCtx, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
    const schedule = async () => {
      const tools = await reminderTools(ctx);
      assert.ok(tools);
      const created = await tools.schedule_task.execute({ title: "Zone", instruction: "Check.", kind: "weekly", time: "09:00", weekdays: [1] }, approvedCtx);
      assert.ok("task" in created);
      await tools.cancel_scheduled_task.execute({ id: created.task.id }, toolCtx);
      return created.task.timeZone;
    };
    assert.equal(await schedule(), "UTC");
    await db
      .update(tables.organization)
      .set({ timeZone: "America/Sao_Paulo" })
      .where(eq(tables.organization.id, orgId))
      .returning()
      .then(([row]) => requireRow(row));
    assert.equal(await schedule(), "America/Sao_Paulo");
  } finally {
    await db.update(tables.organization).set({ timeZone: null }).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
    await db.update(tables.user).set({ timeZone: "UTC" }).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  }
});

async function dueRun(visibility: "personal" | "org" = "personal", channelId = threadId) {
  const chat = await ensureChat({ platform: "web", channelId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Stock <check>", instruction: "Check inventory.",
    visibility, timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) },
    now: new Date(at.getTime() - 60_000),
  });
  const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async (job) => { sends.push(job); }, undefined, { reminderIds: [reminder.id] });
  assert.equal(sends.length, 1);
  const [sent] = sends;
  const attributes: Record<string, unknown> = sent.auth.attributes;
  const { scheduledSegmentId: id, scheduledOccurrenceId } = attributes;
  assert.doesNotMatch(sent.text, /\p{Script=Han}/u);
  assert.match(sent.text, /Instruction: Check inventory/);
  assert.equal(attributes.scheduledTrigger, "schedule");
  assert.equal(attributes.scheduledKind, "once");
  assert.equal(typeof scheduledOccurrenceId, "string");
  assert.ok(typeof id === "string");
  return {
    sent,
    row: () => db.query.message.findFirst({ where: { id } }).then(requireRow),
  };
}

test("a task made in the conversation about a job runs that job, and its results and emails open there", async (t) => {
  const job = randomUUID().replaceAll("-", "").slice(0, 24), jobThread = webThreadId(memberId, job);
  await startJob(memberId, job, { title: "Stock", service: null, taskId: null });
  const session = { auth: { current: memberAuth("waka-web", identity, { webThreadId: jobThread }) } };
  const tools = await reminderTools({ session, now: new Date(), memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext);
  const approved = { session, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
  const schedule = async (title: string) => {
    const created = await tools!.schedule_task.execute({ title, instruction: "Check inventory.", kind: "weekly", time: "09:00", weekdays: [1] }, approved);
    assert.ok("task" in created);
    return db.query.reminder.findFirst({ where: { id: created.task.id }, with: { chat: true } }).then(requireRow);
  };
  const first = await schedule("Stock check");
  assert.equal(first.chat?.channelId, jobThread);
  assert.equal((await readJob(memberId, job))?.taskId, first.id);
  await schedule("Also this");
  assert.equal((await readJob(memberId, job))?.taskId, first.id, "the task that runs the job stays while it is not finished");
  await tools!.cancel_scheduled_task.execute({ id: first.id }, { session } as unknown as ToolContext);
  const instead = await schedule("Instead");
  assert.equal((await readJob(memberId, job))?.taskId, instead.id);

  t.mock.property(process, "env", {
    ...process.env, RESEND_API_KEY: "test-key", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test",
  });
  const emails: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    emails.push(JSON.parse(String(init.body)).text);
    return Response.json({ id: "test-email" });
  });
  for (const visibility of ["personal", "org"] as const) {
    const { sent } = await dueRun(visibility, jobThread);
    assert.ok(sent.target.platform === "web" && sent.target.threadId === jobThread);
    const threads: string[] = [];
    await settleWebScheduledRun(sent.auth, null, "Ready.", async (message) => { threads.push(message.threadId); });
    assert.deepEqual(threads, [jobThread]);
    assert.match(emails.at(-1) ?? "", new RegExp(`https://waka\\.example\\.test/chat\\?job=${job}&org=${orgId}$`));
  }
  // A chat that names another member's conversation is refused before the run starts.
  const foreign = await ensureChat({ platform: "web", channelId: webThreadId("m-other", job), threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  assert.deepEqual(await resolveScheduledTarget({ organizationId: orgId, chatId: foreign.id, createdByUserId: userId, visibility: "personal", executionMode: "turn" }),
    { ok: false, reason: "web_member_unavailable" });
});

test("pausing a weekly task lets the current result arrive, then resume skips missed weeks", async () => {
  const chat = await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Stock", instruction: "Check inventory.",
    visibility: "personal", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  const tick = (at: Date) => dispatchDueReminders(async job => { sends.push(job); }, at, { reminderIds: [task.id] });
  await tick(task.nextRunAt!);
  assert.equal(sends.length, 1);
  const paused = await editReminder(task.id, { status: "paused" }, task.nextRunAt!);
  assert.equal(paused!.nextRunAt, null);
  const messages: string[] = [];
  await settleWebScheduledRun(sends[0].auth, null, "Ready.", async message => { messages.push(message.text); });
  assert.deepEqual(messages, ["Ready."]);
  const later = new Date(+task.nextRunAt! + 15 * 86400_000);
  await tick(later);
  const resumed = await editReminder(task.id, { status: "active" }, later);
  assert.equal(+resumed!.nextRunAt!, +task.nextRunAt! + 21 * 86400_000);
  await tick(later);
  assert.equal(sends.length, 1);
  await tick(resumed!.nextRunAt!);
  assert.equal(sends.length, 2);
});

test("a due task runs with web-only configuration, appends an assistant reply and finishes", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, WHATSAPP_PHONE_NUMBER_ID: "", TELEGRAM_BOT_TOKEN: "", RESEND_API_KEY: "",
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected fetch"); });
  const { sent, row } = await dueRun();
  assert.equal(sent.target.platform, "web");
  assert.equal(sent.target.threadId, threadId);
  assert.equal(sent.auth.authenticator, "waka-web");
  assert.equal(await requireMember({ current: sent.auth }).then((scope) => scope.userId), userId);
  const messages: Array<{ threadId: string; heading?: string; text: string }> = [];
  const append = async (message: typeof messages[number]) => { messages.push(message); };
  await settleWebScheduledRun(sent.auth, null, "Inventory is **ready**.", append);
  await settleWebScheduledRun(sent.auth, null, "Inventory is **ready**.", append);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].threadId, threadId);
  assert.equal(messages[0].heading, "Automação “Stock <check>”");
  assert.equal(messages[0].text, "Inventory is **ready**.");
  const segment = await row();
  assert.equal(segment.status, "done");
  assert.equal(segment.error, null);
  assert.equal(readParts(segment.parts)[0].type, "tool-post_message");
  assert.equal(fetch.mock.callCount(), 0);
});

test("Web history stores just the confirmed delivery names and call IDs alongside the post", async t => {
  t.mock.property(process, "env", { ...process.env, RESEND_API_KEY: "" });
  const { sent, row } = await dueRun();
  const files = [{ callId: "send", filename: "data.csv" }, { callId: "export", filename: "summary.pdf" }];
  const text = "[data.csv](<https://example.test/data>) and [summary.pdf](<https://example.test/pdf>)";
  const append = t.mock.fn(async () => {});
  await settleWebScheduledRun(sent.auth, null, text, append, files);
  await settleWebScheduledRun(sent.auth, null, text, append, files);
  assert.equal(append.mock.callCount(), 1);
  const parts = readParts((await row()).parts);
  assert.deepEqual(turnSentContent([{ role: "assistant", parts }]), { messages: [text], files: ["data.csv", "summary.pdf"] });
  assert.deepEqual(parts.slice(1), files.map(({ callId, filename }) => ({
    type: "tool-send_file", toolCallId: callId, state: "output-available", input: {}, output: { filename },
  })));
});

test("a team task uses team credentials and a silent turn finishes without a message", async () => {
  const { sent, row } = await dueRun("org");
  assert.equal(sent.auth.principalType, "service");
  const chosen = (await languageFor(sent.auth))?.content;
  assert.match(String(chosen), /language its creator uses in this conversation.* If none is clear, use Brazilian Portuguese\.$/);
  await db.update(tables.organization).set({ replyLanguage: "de" }).where(eq(tables.organization.id, orgId));
  assert.match(String((await languageFor(sent.auth))?.content), /^Write every message of this scheduled run in German, whatever language the conversation or the task is in/);
  // A follow-up or goal that continues a chat keeps the language of that chat.
  const followUp = { ...sent.auth, attributes: { ...sent.auth.attributes, scheduledContextMode: "conversation" } };
  assert.match(String((await languageFor(followUp))?.content), /language its creator uses in this conversation/);
  await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId));
  assert.deepEqual(await requireMember({ current: sent.auth }), { orgId, memberId: null, userId: null });
  await settleWebScheduledRun(sent.auth, null, "", async () => assert.fail("A silent run produced a message"));
  const segment = await row();
  assert.equal(segment.status, "done");
  assert.deepEqual(readParts(segment.parts), []);
});

test("reported task coverage survives delivery, retries and repeated settlement", async (t) => {
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
  const posted = t.mock.fn(async (_message: { text: string }) => {});
  for (const [outcome, text] of [
    ["partial", "Verifiquei vendas. O estoque estava indisponível."],
    ["blocked", "Não encontrei a pasta. Qual pasta devo verificar?"],
    ["completed", "Verifiquei vendas e estoque."],
    ["blocked", ""],
  ] as const) {
    const { sent, row } = await dueRun();
    const session = { auth: { current: sent.auth } };
    const tool = dynamicEvaluate(reportProblem)({ session });
    const report = (assessment: string) => tool.execute({ problem: "instruction_unclear", what: "Private diagnostic", outcome: assessment }, { session });
    await report("blocked");
    await report(outcome);
    await settleWebScheduledRun(sent.auth, null, text, posted);
    await settleWebScheduledRun(sent.auth, null, text, posted);
    const segment = await row();
    const anchor = await db.query.message.findFirst({ where: { id: segment.turnId } }).then(requireRow);
    assert.equal(scheduledTriggerOf(readParts(anchor.parts))?.taskOutcome, outcome);
    assert.equal(segment.status, "done");
    assert.equal(posted.mock.calls.at(-1)?.arguments[0].text, text || "Não consegui verificar tudo o que a automação pediu.");
    assert.doesNotMatch(JSON.stringify([segment.parts, anchor.parts]), /Private diagnostic/);
  }
  assert.equal(posted.mock.callCount(), 4);
});

test("a team scheduled task delivers its web file to the recipient's private workspace", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "waka-scheduled-file-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.property(process, "env", { ...process.env, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "", WAKA_LOCAL_BLOB_DIR: dir });
  const { sent } = await dueRun("org");
  const bytes = new TextEncoder().encode("Inventory ready");
  const ctx = {
    session: { auth: { current: sent.auth } }, channel: { metadata: { threadId } }, abortSignal: new AbortController().signal,
    getSandbox: async () => ({
        run: async () => ({ exitCode: 0, stdout: "/workspace/outputs/inventory.txt", stderr: "" }),
        readFile: async () => new Response(bytes).body,
      }),
  } as unknown as ToolContext;
  const result = await sendFile.execute({ path: "outputs/inventory.txt" }, ctx);
  assert.ok("url" in result && result.url);
  const seen = async (output: object) => (await sendFile.toModelOutput!(output as never, undefined as never)).value;
  assert.match(JSON.stringify(await seen(result)), /"sent":"inventory\.txt","note":"The chat already shows its download link/);
  assert.deepEqual(await seen({ sent: "inventory.txt" }), { sent: "inventory.txt" }, "other chats attach the file");
  const prefix = fileScopePrefix({ kind: "user", organizationId: orgId, userId });
  const saved = await workspaceBlobStore().objects().get(prefix + `workspace/outputs/shared/${sha256Hex(bytes)}/inventory.txt`);
  assert.deepEqual(saved?.bytes, bytes);
});

test("web sends one localized failure notice per occurrence, even when the first delivery fails", async (t) => {
  const limited = await dueRun();
  const notices: string[] = [];
  await settleWebScheduledRun(limited.sent.auth, "SESSION_USAGE_LIMIT_REACHED", "", async ({ text }) => { notices.push(text); });
  assert.equal((await limited.row()).error, "turn_limit_reached");
  assert.deepEqual(notices, [
    "A automação “Stock <check>” atingiu o limite de uso desta execução. Divida a automação em etapas menores ou peça a um administrador para aumentar o limite.",
  ]);

  const failedTurn = await dueRun();
  const id = (await failedTurn.row()).id;
  await db.update(tables.message).set({ error: "credits_exhausted" }).where(eq(tables.message.id, id)).returning().then(([row]) => requireRow(row));
  const append = t.mock.fn(async (_message: { id: string; threadId: string; text: string }) => {});
  const settle = () => settleWebScheduledRun(failedTurn.sent.auth, "eve_turn_cancelled", "partial reply", append);
  await Promise.all([settle(), settle()]);
  const [notice] = append.mock.calls.map((call) => call.arguments[0] as { link?: { label: string; path: string; hint?: string } });
  assert.match(notice.link!.path, /^\/reminders\/\S+\?tab=runs&run=\S+$/);
  assert.deepEqual(append.mock.calls.map((call) => call.arguments[0]), [{
    id, threadId, link: { organizationId: orgId, label: "Ver esta execução", path: notice.link!.path }, text: "A automação “Stock <check>” não pôde ser executada porque sua equipe está sem créditos. Peça a um administrador para adicionar créditos.",
  }]);
  assert.equal((await failedTurn.row()).status, "failed");
  assert.equal((await failedTurn.row()).error, "credits_exhausted");

  const failedWrite = await dueRun();
  const write = t.mock.fn(async (_message: { id: string; text: string }) => {
    if (write.mock.callCount() === 0) throw new Error("history unavailable");
  });
  await settleWebScheduledRun(failedWrite.sent.auth, null, "Result", write, [{ callId: "send", filename: "data.csv" }]);
  assert.deepEqual(readParts((await failedWrite.row()).parts), []);
  const failed = await failedWrite.row();
  assert.deepEqual([failed.status, failed.error, refusedResultOf(failed.parts)], ["failed", "web_send_failed", "Result"]);
  assert.deepEqual(write.mock.calls.map((call) => call.arguments[0].id), [failed.id, failed.id + "-notice"],
    "the notice must not take the message ID that a later attempt writes");
  assert.match(write.mock.calls[1]!.arguments[0].text, /salvou o resultado/);
});

test("a configured Resend sender emails a localized notice and link after the result is written", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, RESEND_API_KEY: "test-key", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test",
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.resend.com/emails");
    const payload = JSON.parse(String(init.body));
    assert.deepEqual(payload.to, [email]);
    assert.equal(payload.subject, "Sua automação “Stock <check>” tem um novo resultado");
    assert.match(payload.text, /https:\/\/waka\.example\.test\/chat/);
    assert.match(payload.html, /Stock &lt;check&gt;/);
    return Response.json({ id: "test-email" });
  });
  const { sent, row } = await dueRun();
  const append = t.mock.fn(async () => {});
  await settleWebScheduledRun(sent.auth, null, "Inventory is ready.", append);
  await settleWebScheduledRun(sent.auth, null, "Inventory is ready.", append);
  assert.equal(append.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 1);
  assert.ifError(fetch.mock.calls[0].error);
  assert.equal((await row()).status, "done");
});

test("both emails call the run an automation in every language, never a scheduled task", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, RESEND_API_KEY: "test-key", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test",
  });
  const emails: { subject: string; text: string; html: string }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    emails.push(JSON.parse(String(init.body)));
    return Response.json({ id: "test-email" });
  });
  const setLocale = (locale: string) => db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
  t.after(() => setLocale("pt-BR"));
  for (const [locale, done, failed] of [
    ["en", "Your automation “Stock <check>” has a new result", "Your automation “Stock <check>” did not finish"],
    ["zh", "你的自动任务「Stock <check>」有新结果", "你的自动任务「Stock <check>」未能完成"],
    ["pt-BR", "Sua automação “Stock <check>” tem um novo resultado", "Sua automação “Stock <check>” não foi concluída"],
    ["de", "Ihre Automatisierung „Stock <check>“ hat ein neues Ergebnis", "Ihre Automatisierung „Stock <check>“ wurde nicht abgeschlossen"],
  ]) {
    await setLocale(locale);
    for (const error of [null, "eve_turn_failed"]) await settleWebScheduledRun((await dueRun()).sent.auth, error, "Inventory is ready.", async () => {});
    const sent = emails.splice(0);
    assert.deepEqual(sent.map(({ subject }) => subject), [done, failed]);
    for (const { text, html } of sent) assert.doesNotMatch(text + html, /scheduled task|定时任务|tarefa|Aufgabe/i, locale);
  }
});

test("the email about a result with a gap opens the run", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, RESEND_API_KEY: "test-key", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test",
  });
  let text = "";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    text = JSON.parse(String(init.body)).text;
    return Response.json({ id: "test-email" });
  });
  const { sent, row } = await dueRun();
  await recordScheduledOutcome((await row()).id, "partial");
  await settleWebScheduledRun(sent.auth, null, "O estoque estava indisponível.", async () => {});
  assert.match(text, /Ver esta execução: https:\/\/waka\.example\.test\/reminders\/\S+\?tab=runs&run=[^&\s]+&org=[^&\s]+$/);
});

test("a WhatsApp-only account gets the web result without email", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, RESEND_API_KEY: "test-key", RESEND_EMAIL_DOMAIN: "example.test",
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected email"); });
  await db.update(tables.user).set({ email: "wa-schedule@whatsapp.invalid" }).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  const { sent, row } = await dueRun();
  const append = t.mock.fn(async () => {});
  await settleWebScheduledRun(sent.auth, null, "Inventory is ready.", append);
  assert.equal(append.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await row()).status, "done");
});

test("deliveryTurnEvents filters out an overlapping earlier turn's events from a queued web reply", async () => {
  const events = [
    { type: "delivery.admitted", data: { deliveryId: "del-user" } },
    { type: "content.delta", scope: { turnId: "turn_sched" }, data: { kind: "text", partId: "p0", delta: "Scheduled " } },
    { type: "content.delta", data: { partId: "p0", delta: "output" } },
    { type: "content.completed", scope: { turnId: "turn_sched" }, data: { kind: "text", partId: "p0", value: "Scheduled output" } },
    { type: "call.requested", scope: { turnId: "turn_sched" }, data: { callId: "c0", capability: { name: "export_doc_pdf" } } },
    { type: "call.settled", scope: { turnId: "turn_sched" }, data: { callId: "c0", outcome: "completed" } },
    { type: "interaction.opened", scope: { turnId: "turn_sched" }, data: { interactionId: "i0", request: { kind: "approval", prompt: "Approve?" } } },
    { type: "turn.settled", scope: { turnId: "turn_sched" }, data: { turnId: "turn_sched", outcome: "failed", error: { code: "credits_exhausted" } } },
    { type: "delivery.consumed", scope: { turnId: "turn_user" }, data: { deliveryId: "del-user", turnId: "turn_user" } },
    { type: "content.delta", scope: { turnId: "turn_user" }, data: { kind: "text", partId: "p1", delta: "User " } },
    { type: "content.delta", data: { partId: "p1", delta: "reply" } },
    { type: "content.completed", scope: { turnId: "turn_user" }, data: { kind: "text", partId: "p1", value: "User reply" } },
    { type: "turn.settled", scope: { turnId: "turn_user" }, data: { turnId: "turn_user", outcome: "completed" } },
  ];
  const seen: string[] = [];
  for await (const event of deliveryTurnEvents({
    deliveryId: "del-user",
    stream: async function* () {
      for (const event of events) yield event as never;
    },
  })) {
    const part = event.type === "content.delta" ? event.data.delta : "";
    seen.push(`${event.type}:${event.scope?.turnId ?? "follow"}:${part}`);
  }
  assert.deepEqual(seen, [
    "content.delta:turn_user:User ",
    "content.delta:follow:reply",
    "content.completed:turn_user:",
    "turn.settled:turn_user:",
  ]);

  const ended: string[] = [];
  for await (const event of deliveryTurnEvents({
    deliveryId: "del-user",
    stream: async function* () {
      yield { type: "delivery.admitted", data: { deliveryId: "del-user" } } as never;
      yield { type: "session.ended", data: { outcome: "failed" } } as never;
    },
  })) {
    ended.push(event.type);
  }
  assert.deepEqual(ended, ["session.ended"]);
});

test("a run that cannot be claimed does not hold up the others, and the next tick starts it", async t => {
  const chat = await ensureChat({ organizationId: orgId, platform: "web", channelId: threadId, threadRootId: memberId, chatType: "p2p" });
  const due = new Date(Math.ceil(Date.now() / 60_000) * 60_000), started: string[] = [];
  const reminderIds = await Promise.all(["Stock", "Orders"].map(async title => (await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, title, instruction: "Check it.",
    visibility: "personal", timeZone: "UTC", schedule: { kind: "once", at: due.toISOString().slice(0, 16) }, now: new Date(+due - 60_000),
  })).id));
  const tick = () => dispatchDueReminders(async job => { started.push(job.title); }, due, { reminderIds });
  const pool = db.$client, connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  let claims = 0;
  // Only a transaction asks for a connection without a callback.
  const broken = t.mock.method(pool, "connect", ((...args: unknown[]) =>
    args.length || claims++ ? connect(...args) : Promise.reject(new Error("Transaction timed out"))) as never);
  await assert.rejects(tick(), /Transaction timed out/);
  broken.mock.restore();
  assert.equal(started.length, 1);
  await tick();
  assert.deepEqual(started.sort(), ["Orders", "Stock"]);
});

test("only the creator can resume the original occurrence and the next slot still runs once", async t => {
  const chat = await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Inventory", instruction: "Count items.",
    visibility: "personal", contextMode: "conversation", timeZone: "UTC",
    schedule: { kind: "interval", everyMinutes: 60, start: new Date().toISOString().slice(0, 16) },
  });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  const tick = (at: Date) => dispatchDueReminders(async job => { jobs.push(job); }, at, { reminderIds: [reminder.id] });
  await tick(reminder.nextRunAt!);
  const [first] = jobs;
  assert.equal(scheduledSessionAddress("web", threadId, first.auth), threadId);
  const id = randomUUID();
  const cardId = scheduledBudgetId(id);
  t.after(() => closeScheduledBudget(id));
  const session = { id: randomUUID(), auth: { current: first.auth } };
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0,
    checkpoint: { steps: 1, progress: "Contei os livros. Faltam os jornais." } }));
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  const posted: string[] = [];
  const before = Date.now();
  await showScheduledBudget(session, id, async (card, key, locale) => {
    assert.equal(key, cardId);
    assert.equal(locale, "pt-BR");
    assert.deepEqual(card.options.map(option => option.label), ["Continuar", "Parar aqui"]);
    posted.push(card.prompt);
  });
  assert.match(posted[0], /Inventory[\s\S]*Contei os livros. Faltam os jornais[\s\S]*24 horas/);
  const pending = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "scheduled-budget", cacheKey: cardId } });
  assert.ok(pending?.expiresAt && pending.expiresAt.getTime() >= before + 86_400_000 && pending.expiresAt.getTime() <= Date.now() + 86_400_000);
  await waitForScheduledBudget({ sessionId: session.id, interactionId: id, auth: first.auth });
  const next = new Date(reminder.nextRunAt!.getTime() + 3_600_000);
  await tick(next);
  await tick(next);
  assert.equal(jobs.length, 2);
  assert.notEqual(first.occurrenceId, jobs[1].occurrenceId);
  assert.equal(scheduledSessionAddress("web", threadId, jobs[1].auth), JSON.stringify([threadId, jobs[1].occurrenceId]));
  const sender = { channel: "waka-web", ...identity };
  for (const other of [{ userId: randomUUID() }, { memberId: randomUUID() }, { orgId: randomUUID() }, { channel: "waka-slack" }]) {
    await answerScheduledBudget(cardId, "continue", { ...sender, ...other });
    await answerScheduledBudget(cardId, "stop-here", { ...sender, ...other });
  }
  await answerScheduledBudget(cardId, "approve", sender);
  const goalThread = webConversationThreadId(identity.memberId, "goal-" + randomUUID());
  await answerScheduledBudget(cardId, "continue", { ...sender, threadId: goalThread });
  await privateChatInput(memberAuth("waka-web", identity, { webThreadId: goalThread }), "1");
  assert.equal(respond.mock.callCount(), 0);
  await answerScheduledBudget(cardId, "continue", sender);
  assert.deepEqual(respond.mock.calls[0].arguments, [session.id, [{ interactionId: id, optionId: "approve", text: "continue" }], { auth: first.auth }]);
  await closeScheduledBudget(id);
  await answerScheduledBudget(cardId, "stop-here", sender);
  assert.equal(respond.mock.callCount(), 1);
});

test("a continuation card is in the language of its progress, not the account's", async t => {
  const { sent } = await dueRun();
  const interactionId = randomUUID();
  t.after(() => closeScheduledBudget(interactionId));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0, checkpoint: { steps: 3, progress: "已完成 3 步，还剩 5 步。" } }));
  await showScheduledBudget({ id: randomUUID(), auth: { current: sent.auth } }, interactionId, async (card, _key, locale) => {
    assert.equal(locale, "zh");
    assert.deepEqual(card.options.map(option => option.label), ["继续", "到此为止"]);
    assert.match(card.prompt, /24 小时内没回复/);
  });
});

test("the creator's messages answer an open card or end its wait, so the chat never stays silent", async t => {
  const respond = t.mock.method(sessions, "respond", async () => ({ sessionId: "run", deliveryId: "answer" }));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0, checkpoint: { steps: 1, progress: "已完成 1 步。" } }));
  const { sent } = await dueRun();
  const card = async (attributes: Record<string, string> = {}, post = async () => {}) => {
    const interactionId = randomUUID();
    t.after(() => closeScheduledBudget(interactionId));
    respond.mock.resetCalls();
    await showScheduledBudget({ id: randomUUID(), auth: { current: { ...sent.auth, attributes: { ...sent.auth.attributes, ...attributes } } } },
      interactionId, post);
    return () => closeScheduledBudget(interactionId);
  };
  const answers = () => respond.mock.calls.map(call => (call.arguments as unknown as [string, { text: string }[]])[1][0].text);
  // The card is already routable even if the channel is still waiting for the post to finish.
  const closeOpening = await card({}, async () => { await privateChatInput(auth, "Continue"); });
  assert.deepEqual(answers(), ["continue"]);
  await closeOpening();
  for (const [text, choice] of [["继续", "continue"], [" Continue. ", "continue"], ["1", "continue"], ["到此为止。", "stop"], ["2", "stop"]] as const) {
    const close = await card();
    assert.ok(await messageScheduledBudget(auth, text), text);
    assert.deepEqual(answers(), [choice], text);
    await close();
  }
  for (const text of ["What is the capital of France?", "继续，但是先查价格", null]) {
    const close = await card();
    assert.equal(await messageScheduledBudget(auth, text), null);
    assert.deepEqual(answers(), ["stop"]);
    await close();
  }
  // In a free chat the same words may answer an approval or a question there.
  for (const own of [{ scheduledOverlap: "true" }, { scheduledContextMode: "task" }] as Record<string, string>[]) {
    const close = await card(own);
    for (const text of ["1", "2", "继续", "到此为止", "What is the capital of France?"]) assert.equal(await messageScheduledBudget(auth, text), undefined);
    assert.deepEqual(answers(), [], "only the buttons answer a run in its own session");
    await close();
  }
  await card();
  assert.equal(await messageScheduledBudget(memberAuth("waka-web", { ...identity, userId: randomUUID() }), "继续"), undefined);
  assert.equal(await messageScheduledBudget(auth, "继续", "another thread"), undefined);
  assert.deepEqual(answers(), []);
  assert.ok(await messageScheduledBudget(auth, "继续"));
  assert.deepEqual(answers(), ["continue"]);
});

test("an undeliverable continuation resumes only the final handoff", async t => {
  const { sent } = await dueRun();
  const sessionId = randomUUID(), interactionId = randomUUID();
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0, checkpoint: { steps: 2, progress: "" } }));
  await showScheduledBudget({ id: sessionId, auth: { current: sent.auth } }, interactionId, async () => { throw Error("Channel unavailable"); });
  await waitForScheduledBudget({ sessionId, interactionId, auth: sent.auth });
  assert.deepEqual(respond.mock.calls[0].arguments, [sessionId, [{ interactionId, optionId: "approve", text: "unavailable" }], { auth: sent.auth }]);
});

test("a card whose session is gone is closed when it expires, and one that Eve cannot reach now is tried again", async t => {
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0, checkpoint: { steps: 2, progress: "" } }));
  for (const [error, open] of [[new SessionStrandedError({ kind: "session" } as never), false], [new SessionNotActiveError(), false], [new SessionNotActiveError({ retryable: true }), true], [new Error("offline"), true]] as const) {
    const { sent } = await dueRun(), interactionId = randomUUID();
    t.after(() => closeScheduledBudget(interactionId));
    await showScheduledBudget({ id: randomUUID(), auth: { current: sent.auth } }, interactionId, async () => {});
    await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, scheduledBudgetId(interactionId)));
    const respond = t.mock.method(sessions, "respond", async () => { throw error; });
    await expireScheduledBudgets();
    assert.equal(await hasScheduledBudget(interactionId), open, error.name);
    respond.mock.restore();
    await closeScheduledBudget(interactionId);
  }
});
