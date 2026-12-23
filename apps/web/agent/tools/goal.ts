import {
  billingEnabled, changeGoal, db, listConnectionAccounts, listGoals, readCreditUsd, startGoal, type GoalActor,
} from "@waka/db";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";
import { creditsToMicros } from "../../lib/billing-model";
import { isSlackGoalsEnabled } from "../../lib/feature-flags";
import { turnChatAudience } from "../lib/chat-audience";
import { connectorFingerprint } from "../lib/connector-batch";
import { goalWatches, planWatch, stopWatch, watchInput } from "../lib/goal-events";
import { channelNotice, goalAccounts, goalActor, goalCardLocale, goalView, postGoalReply } from "../lib/goals";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { parseToolInput } from "../lib/tool-support";

const text = z.string().trim().min(1);
const capCredits = z.number().int().positive().describe("Total for all checks. One check often costs 300 credits or more, because it rereads this conversation. Suggest enough for the checks you plan, and say so when the person’s number covers only a few.");
const title = text.max(120);
const doneWhen = text.max(1000).describe("Include any deadline.");
const step = text.max(180);
const startPlan = z.array(step).min(1).max(20);
const updatedPlan = z.array(z.object({ step, done: z.boolean() })).min(1).max(20);
const note = text.max(500);
const progress = note.describe("Where the goal stands, in one or two plain sentences for the person, such as 7 of 10 interviews booked. This conversation already keeps your notes and sources.");
const waitingFor = note.describe("Only what the person must decide or do before you can continue. Leave it out while you wait for a reply from someone else, a date or your next check.");
const result = text.max(3000).describe("The complete answer the person asked for, or a link to it. This is the message they get, so do not just say it is done.");
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }),
  z.object({ action: z.enum(["pause", "resume", "stop"]) }),
  z.object({ action: z.literal("start"), title, doneWhen, plan: startPlan, capCredits,
    connectionIds: z.array(text).optional() }),
  z.object({ action: z.literal("cap"), capCredits }),
  z.object({ action: z.literal("check"), at: z.iso.datetime({ offset: true }) }),
  z.object({ action: z.literal("update"), plan: updatedPlan, progress, waitingFor: waitingFor.optional() }),
  z.object({ action: z.literal("accounts"), service: text }),
  z.object({ action: z.literal("authorize"), connectionId: text }),
  watchInput,
  z.object({ action: z.literal("unwatch"), sourceId: text }),
  z.object({ action: z.literal("finish"), result, plan: updatedPlan.optional() }),
]);

const copy = {
  en: ["Start this goal?", "Done when", "Plan", "Credit cap", "I’ll act with your own accounts.", "Billing is off. No cap applies.", "Change the credit cap?"],
  zh: ["开始这个目标？", "完成条件", "计划", "积分上限", "我会使用你自己的账号执行。", "未开启计费，不设积分上限。", "修改积分上限？"],
  "pt-BR": ["Iniciar esta meta?", "Conclusão", "Plano", "Limite de créditos", "Vou usar suas próprias contas.", "A cobrança está desativada. Não há limite.", "Alterar o limite de créditos?"],
  de: ["Ziel starten?", "Erreicht, wenn", "Plan", "Kreditlimit", "Ich nutze deine eigenen Konten.", "Abrechnung deaktiviert. Es gilt kein Limit.", "Kreditlimit ändern?"],
};

const addAccount = {
  en: "Allow this account for this goal only?",
  zh: "只允许这个目标使用此账号？",
  "pt-BR": "Permitir esta conta só para esta meta?",
  de: "Dieses Konto nur für dieses Ziel erlauben?",
};

async function selectedAccount(actor: GoalActor, id: string) {
  const [account] = await listConnectionAccounts(actor.organizationId, undefined, actor.userId, id);
  if (!account || account.status !== "active" || (account.scope === "personal" ? !account.isOwner : actor.personalAccountsOnly)) {
    throw new Error("Select your own active account or a team account allowed in this channel.");
  }
  return account;
}

async function review(actor: GoalActor, raw: unknown) {
  const input = parseToolInput(actionSchema, raw);
  if (input.action === "watch") return (await planWatch(actor, input)).review;
  if (input.action !== "start" && input.action !== "cap" && input.action !== "authorize") return null;
  const existing = (await listGoals(actor)).find(row => ["active", "paused"].includes(row.status));
  if (input.action === "authorize") {
    if (!existing || existing.status !== "active" || existing.createdByUserId !== actor.userId) throw new Error("Only the creator can add an account.");
    const account = await selectedAccount(actor, input.connectionId);
    const grant = connectorFingerprint(null, account);
    const locale = await goalCardLocale(actor.userId, existing.title);
    const prompt = [addAccount[locale], ...channelNotice(actor, locale), existing.title, account.provider + " · " + account.label].join("\n");
    return { actor, prompt, grant, pin: JSON.stringify([actor, existing.id, grant, prompt]) };
  }
  if (actor.wakeId) throw new Error("Only a person can authorize a goal or cap.");
  if (input.action === "start" && existing) throw new Error("Read the current goal before starting another.");
  if (input.action === "cap" && (!existing || (existing.createdByUserId !== actor.userId && !await db.query.member.findFirst({
    where: { id: actor.memberId, organizationId: actor.organizationId, userId: actor.userId, role: "admin" }, columns: { id: true },
  })))) throw new Error("Only the creator or a team admin can change the cap.");
  const locale = await goalCardLocale(actor.userId,
    ...(input.action === "start" ? [input.title, input.doneWhen, ...input.plan] : [existing!.title]));
  const [start, done, steps, cap, notice, off, change] = copy[locale];
  const capMicros = creditsToMicros(input.capCredits, readCreditUsd());
  const grants: string[] = [];
  const lines = [input.action === "start" ? start : change, input.action === "start" ? input.title : existing!.title,
    billingEnabled() ? cap + " · " + input.capCredits : off];
  if (input.action === "start") {
    lines.push(done + " · " + input.doneWhen, steps, ...input.plan.map((step, i) => `${i + 1}. ${step}`), notice, ...channelNotice(actor, locale));
    for (const id of input.connectionIds ?? []) {
      const account = await selectedAccount(actor, id);
      grants.push(connectorFingerprint(null, account));
      lines.push(account.provider + " · " + account.label);
    }
  }
  const prompt = lines.join("\n");
  if (prompt.length > 2500) throw new Error("Shorten the plan to fit the approval card.");
  return { actor, prompt, grants, capMicros: BigInt(capMicros),
    pin: JSON.stringify([actor, existing?.id, input, capMicros, grants, prompt]) };
}

// Providers expect a top-level object. Validate each action's required fields
// with the same discriminated schema at approval and execution.
export const goal = defineTool({
  description: "Manage this Slack thread’s long-running goal. Read before starting. Agree on what done means, a plan, accounts and total credits. Use accounts to select connectionIds for start. Request authorize for a new account. Watch matching events by sourceId, connectionId + triggerId, slackChannel or webhook name. A new watch replaces the filter on that source. After each step update progress and choose a next check. Ask before the first outbound email or a major plan change. Report only results, problems or decisions. Slow down after unanswered updates. Finish with the complete result. People also pause, resume, stop and change the cap on the Goals page, which this conversation does not show. Trust the status returned here over earlier messages, and never pause or resume to undo a change you did not make.",
  inputSchema: z.object({
    ...watchInput.partial().shape,
    action: z.enum(["read", "start", "accounts", "authorize", "watch", "unwatch", "check", "update", "finish", "pause", "resume", "stop", "cap"]),
    title: title.optional(), doneWhen: doneWhen.optional(), capCredits: capCredits.optional(),
    plan: z.union([startPlan, updatedPlan]).optional().describe("Start with step names. For update and finish, send every step with its done flag. When finishing, drop steps that were not needed."),
    connectionIds: z.array(text).optional(), service: text.optional(), at: z.iso.datetime({ offset: true }).optional(),
    progress: progress.optional(), waitingFor: waitingFor.optional(), result: result.optional(),
  }),
  approval: reviewedApproval("goal-target", async (raw, { session }) => {
    const actor = await goalActor(session.auth);
    if (!actor) throw new Error("A verified internal Slack thread is required.");
    return review(actor, raw);
  }),
  async execute(raw, ctx) {
    const actor = await goalActor(ctx.session.auth);
    if (!actor || ctx.session.parent) throw new Error("A verified internal Slack thread is required.");
    const input = parseToolInput(actionSchema, raw);
    const rows = await listGoals(actor);
    const current = rows.find(row => ["active", "paused"].includes(row.status));
    if (input.action === "read") {
      const row = current ?? rows[0];
      if (!row) return { status: "none" };
      return { ...await goalView(row), ...(row.createdByUserId === actor.userId && { watches: await goalWatches(actor.organizationId, row.id) }) };
    }
    if (input.action === "watch") {
      const plan = await planWatch(actor, input);
      if (plan.review) (await claimReview("goal-target", actor, ctx))(plan.review.pin);
      return plan.save();
    }
    if (input.action === "accounts") {
      const accounts = await listConnectionAccounts(actor.organizationId, input.service, actor.userId);
      return accounts.filter(a => a.status === "active" && (a.scope === "team" ? !actor.personalAccountsOnly : a.isOwner))
        .map(a => ({ connectionId: a.id, scope: a.scope, ...(a.scope === "team" || actor.threadId.startsWith("D") ? { label: a.label } : {}) }));
    }
    if (input.action === "authorize") {
      const approved = await claimReview("goal-target", actor, ctx);
      const reviewed = await review(actor, input);
      if (!current || !reviewed || !("grant" in reviewed) || !reviewed.grant) throw new Error("Request fresh approval.");
      approved(reviewed.pin);
      const grant = reviewed.grant;
      goalAccounts.update(previous => ({ id: current.id, grants: [...new Set([...(previous.id === current.id ? previous.grants : []), grant])] }));
      return { authorized: true };
    }
    if (input.action === "start" || input.action === "cap") {
      const approved = await claimReview("goal-target", actor, ctx);
      const reviewed = await review(actor, input);
      if (!reviewed || !("capMicros" in reviewed) || !reviewed.capMicros) throw new Error("Request fresh approval.");
      approved(reviewed.pin);
      const { grants, capMicros } = reviewed;
      if (input.action === "start") {
        const row = await startGoal(actor, {
          title: input.title, instruction: input.doneWhen, plan: input.plan, capMicros,
        });
        if (grants.length) goalAccounts.update(() => ({ id: row.id, grants }));
        return goalView(row);
      }
      return goalView(await changeGoal(actor, current!.id, { action: "cap", capMicros }));
    }
    if (!current) throw new Error("No unfinished goal in this thread.");
    if (input.action === "unwatch") return stopWatch(actor, current.id, input.sourceId);
    const changed = await changeGoal(actor, current.id,
      input.action === "check" ? { action: "check", at: new Date(input.at) } : input);
    if (input.action === "finish" && actor.wakeId) await postGoalReply(actor, input.result);
    return goalView(changed);
  },
});

export default defineDynamic(async ctx => {
  if (ctx.session.parent || ctx.session.auth.current?.authenticator !== "waka-slack") return null;
  const actor = await goalActor(ctx.session.auth, await turnChatAudience(ctx));
  return actor && (actor.wakeId || await isSlackGoalsEnabled(actor.organizationId)) ? { goal } : null;
});
