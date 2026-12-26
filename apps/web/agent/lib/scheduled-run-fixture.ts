import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { TestContext } from "node:test";
import { eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";
import { db, ensureChat, setConnectionToolPolicy, tables, transaction, webThreadId, type ToolPolicyMode } from "@waka/db";

import type { ApprovalMode } from "../../lib/approval-mode";
import { setApprovalMode } from "../../lib/api/team-settings";
import { connectorTools } from "../tools/connectors";
import { reminderTools } from "../tools/reminders";
import { approvalCard } from "./approval-fixture";
import { releaseStep } from "./scheduled-budget";
import { readTaskConsents, replaceTaskConsents, type TaskConsent } from "./scheduled-consent-store";
import { dispatchDueReminders } from "./scheduled-run";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

export const send = "gmail.send_email", list = "gmail.list_messages", add = "gmail.create_email_draft", trash = "gmail.trash_message", draft = "gmail.send_draft";
export const append = "googlesheets.spreadsheets_values_append", sheet = "googlesheets.add_sheet";
const object = (names: string[]) => ({ type: "object", properties: Object.fromEntries(names.map(name => [name, {}])), additionalProperties: false });
export const catalog = [
  { actionId: send, service: "gmail", operationType: "write", displayName: "Send email", inputSchema: object(["to", "cc", "subject", "body"]) },
  { actionId: draft, service: "gmail", operationType: "write", displayName: "Send draft", inputSchema: object(["id"]) },
  { actionId: list, service: "gmail", operationType: "read", inputSchema: object(["query"]) },
  { actionId: add, service: "gmail", operationType: "write", displayName: "Create email draft", inputSchema: object(["to", "body"]) },
  { actionId: trash, service: "gmail", operationType: "destructive", inputSchema: object(["id"]) },
  { actionId: append, service: "googlesheets", operationType: "write", displayName: "Append rows", inputSchema: object(["spreadsheetId", "range", "values"]) },
  { actionId: sheet, service: "googlesheets", operationType: "write", displayName: "Add sheet", inputSchema: object(["spreadsheetId", "title"]) },
];
export const report = { actionId: send, fixed: { to: "boss@example.test", subject: "Weekly report" }, variable: ["body"] };
export const call = { actionId: send, input: { to: "boss@example.test", subject: "Weekly report", body: "All good" } };
export const orders = { actionId: append, fixed: { spreadsheetId: "sales" }, variable: ["range", "values"] };
export const addOrders = { actionId: append, input: { spreadsheetId: "sales", range: "A1", values: [["Lamp", 40]] } };
export const heading = /After you approve, this task will do the following without asking again, possibly more than once per run:/;
export const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");

/** A turn in Eve, with session state of its own. */
export const inEve = <T>(run: () => Promise<T>, container = new ContextContainer()): Promise<T> => contextStorage.run(container, run);

export async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  const { orgId, userId, memberId } = f;
  Object.assign(process.env, { OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" });
  const held = readTaskConsents;
  const hold = (id: string, consents: TaskConsent[]) => transaction(tx => replaceTaskConsents({ id, organizationId: orgId }, consents, tx));
  /** Every approval of this team. */
  const rows = () => db.$count(tables.reminderToolConsent, eq(tables.reminderToolConsent.organizationId, orgId));
  const sent: unknown[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (!String(url).includes("connector.example.test") && !String(url).endsWith("/mcp")) return fetch(url, options);
    if (String(url).includes("/v1/actions?")) return Response.json({ data: catalog.map(({ actionId: id, ...action }) => ({ id, ...action })) });
    if (String(url).endsWith("/mcp")) {
      const rpc = JSON.parse(String(options.body)), id = rpc.params.arguments.actionId;
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: id ? { action: catalog.find(item => item.actionId === id) } : { actions: catalog } } });
    }
    sent.push(JSON.parse(String(options.body)));
    return Response.json({ data: { output: { ok: true } } });
  });
  async function account(label: string, scope: "personal" | "team", owner = memberId, provider = "gmail") {
    const id = randomUUID();
    await db.insert(tables.connection).values({
      id, organizationId: orgId, provider, accountLabel: label, status: "active", connectedAccountId: "grant-" + id,
      remoteProjectId: "fixture", providerConfigId: "config", remoteUserId: scope === "personal" ? owner : orgId, ownerMemberId: scope === "personal" ? owner : null,
    });
    return id;
  }
  const threadId = webThreadId(memberId);
  await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const turn = { id: randomUUID() };
  const current = memberAuth("waka-web", f, { webThreadId: threadId });
  const chat = { session: { id: randomUUID(), auth: { current, initiator: current }, turn }, turn, now: new Date(), channel: { metadata: { threadId } },
    abortSignal: AbortSignal.timeout(60_000), getToken: async () => ({}), memo: async (_key: unknown, run: () => unknown) => run() };
  const tools = async (ctx: unknown = chat) => (await reminderTools(ctx as DynamicContext))!;
  const weekly = { kind: "weekly", time: "09:00", weekdays: [1], title: "Report", instruction: "Send the weekly report to my boss." };
  const create = async (actions: unknown[] | undefined, more: Record<string, unknown> = {}, ctx: unknown = chat) =>
    approvalCard((await tools(ctx)).schedule_task, { ...weekly, ...(actions && { actions }), ...more }, ctx);
  const update = async (input: Record<string, unknown>) => approvalCard((await tools()).update_scheduled_task, input, chat);
  const saved = async (actions: unknown[], more: Record<string, unknown> = {}) => {
    const card = await create(actions, more);
    const text = await card.approve();
    const { task } = await card.execute() as { task: { id: string } };
    return { id: task.id, text };
  };
  const policy = (connectionId: string, actionId: string, mode: ToolPolicyMode | null) => setConnectionToolPolicy({ connectionId, actionId, mode, updatedByUserId: userId });
  const mode = (mode: ApprovalMode) => setApprovalMode({ organizationId: orgId, userId, role: "admin" }, mode);
  /** Saves a task from its card and takes the run that the scheduler starts for it. */
  async function fromCard(actions: unknown[]) {
    await db.update(tables.user).set({ timeZone: "UTC" }).where(eq(tables.user.id, userId));
    const due = new Date(Math.floor(Date.now() / 60_000 - 1) * 60_000);
    const { id, text } = await saved(actions, { time: due.toISOString().slice(11, 16), weekdays: [1, 2, 3, 4, 5, 6, 7] });
    await db.update(tables.reminder).set({ nextRunAt: due }).where(eq(tables.reminder.id, id));
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [id] });
    const { auth, text: trigger } = jobs[0]!;
    return { id, text, trigger, ctx: { ...chat, session: { id: randomUUID(), auth: { current: auth, initiator: auth } } } as unknown as ToolContext };
  }
  /** A real scheduled run of a task that holds these consents. */
  async function run(consents: Partial<TaskConsent>[], connectionId: string, visibility: "personal" | "org" = "personal", target = "web") {
    const { ctx, task } = await scheduledToolsContext(f, target, visibility);
    await hold(task.id, consents.map(consent => ({ connectionId, connectedAccountId: "grant-" + connectionId, actionId: send, approvedByUserId: userId,
      fixed: report.fixed, variable: report.variable, ...consent })));
    return { ctx: { ...ctx, getToken: async () => ({}) } as unknown as ToolContext, task };
  }
  const connectors = connectorTools(process.env)!;
  const action = connectors.connector_execute_action;
  /** Ask for the call as Eve does, then run it. */
  async function attempt(ctx: ToolContext, input: Record<string, unknown> = call) {
    const decision = await inEve(() => approvalCard(action, input, ctx).request()).catch((error: Error) => ({ type: "denied", reason: error.message }));
    // A run in its creator's private chat asks instead, and has one card at a time.
    if (decision === "user-approval") await releaseStep({ sessionId: ctx.session.id });
    const before = sent.length;
    const outcome = await (action.execute as (input: unknown, ctx: ToolContext) => Promise<{ ok: boolean }>)(input, ctx).catch((error: Error) => error);
    return { decision, ok: !(outcome instanceof Error) && outcome.ok, error: outcome instanceof Error ? outcome.message : undefined, sent: sent.length - before };
  }
  /** The task's approvals do not cover the call: it asks or is refused, and never runs by itself. */
  const refused = async (ctx: ToolContext, why: string, input: Record<string, unknown> = call) => {
    const result = await attempt(ctx, input);
    if (result.decision !== "user-approval") assert.match(JSON.stringify(result.decision), /needs approval/, why);
    assert.match(result.error ?? "", /needs approval/, why);
    assert.equal(result.sent, 0, why);
  };
  const covered = async (ctx: ToolContext, why: string, input: Record<string, unknown> = call) =>
    assert.deepEqual(await attempt(ctx, input), { decision: "not-applicable", ok: true, error: undefined, sent: 1 }, why);
  const role = (value: string) => db.update(tables.member).set({ role: value }).where(eq(tables.member.id, memberId));
  return { f, held, hold, rows, sent, account, chat, create, update, saved, policy, mode, fromCard, run, attempt, refused, covered, role, connectors, weekly, tools };
}
