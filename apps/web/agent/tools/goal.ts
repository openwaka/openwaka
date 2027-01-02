import { randomUUID } from "node:crypto";
import {
  billingEnabled, changeGoal, db, listConnectionAccounts, listGoals, listOwnGoals, parseWebThreadId, readCreditUsd, scheduleGoalCheck, startGoal, visibleGoals, webConversationThreadId, type GoalActor,
} from "@waka/db";
import { defineDynamic, defineTool, type DynamicContext, type ToolContext } from "eve/tools";
import { z } from "zod";
import { previousDeliveries } from "../lib/goal-history";
import { syncSubscription } from "../../lib/app-subscriptions";
import { isTeamsPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { teamsSignInSettings } from "../../lib/auth/teams-sign-in";
import { creditsToMicros } from "../../lib/billing-model";
import { isSlackGoalsEnabled, isUnifiedGoalsEnabled, isWebGoalsEnabled } from "../../lib/feature-flags";
import { goalAccountsNotice, goalCap, goalCapNote, goalCardCopy, goalSharedNotice } from "@waka/protocol/goal-plan";
import { webReplyPrefix } from "@waka/protocol/web-chat";
import { RefusedDelivery, SlackRateLimited } from "../lib/final-reply";
import { requireSlackWatchAccess } from "../lib/slack-goal-access";
import { clearDeniedSlackWatches } from "../lib/slack-event-access";
import { hasSlackReview } from "../lib/slack-external-review";
import { turnChatAudience } from "../lib/chat-audience";
import { connectorFingerprint } from "../lib/connector-batch";
import { goalWatches, planWatch, stopWatch, watchInput, watchMatchError } from "../lib/goal-events";
import { askInTeams, channelNotice, goalAccounts, goalActor, goalCardLocale, goalRoom, goalUrl, goalView, notifyWebGoal, postGoalPaused, postGoalReply } from "../lib/goals";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { dispatchDueReminders } from "../lib/scheduled-run";
import { sessionIdentity } from "../lib/identity";
import type { MemberAuth } from "../lib/tool-support";
import { chargeAnchorId } from "../lib/turn-credits";
import { readTurnLimits } from "../lib/turn-limits";
import { unifiedTurn } from "../lib/task-rollout";
import { webGoalRoom } from "../lib/web-conversation";

const text = z.string().trim().min(1);
const capCredits = z.number().int().positive().describe("Total for the work right after approval, which always finishes, and for all checks. One check often costs 300 credits or more, because it rereads this conversation. Suggest enough for the checks you plan, and say so when the person’s number covers only a few.");
const title = text.max(120);
const doneWhen = text.max(1000).describe("Include any deadline.");
const step = text.max(180);
const startPlan = z.array(step).min(1).max(20);
const updatedPlan = z.array(z.object({ step, done: z.boolean() })).min(1).max(20);
const note = text.max(500);
const progress = note.describe("Where the goal stands, in one or two plain sentences for the person, such as 7 of 10 interviews booked. This conversation already keeps your notes and sources.");
const waitingFor = note.describe("Only what the person must decide or do before you can continue. Leave it out while you wait for a reply from someone else, a date or your next check.");
const result = text.max(3000).describe("This is the message people receive, so put the complete result here without posting it in chat first.");
const visibility = z.enum(["personal", "org"]).optional().describe("Web and Teams starts only. Default personal. Use org only if asked to let the whole team read the goal: its conversation, files and result.");
const checkTime = z.iso.datetime({ offset: true });
const checkAt = checkTime.transform(at => new Date(at));
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), service: text.optional() }),
  z.object({ action: z.enum(["pause", "resume", "stop"]) }),
  z.object({ action: z.literal("start"), title, doneWhen, plan: startPlan, capCredits, visibility,
    connectionIds: z.array(text).optional() }),
  z.object({ action: z.literal("cap"), capCredits }),
  z.object({ action: z.literal("check"), at: checkAt }),
  z.object({ action: z.literal("update"), plan: updatedPlan.optional(), progress, waitingFor: waitingFor.optional(), at: checkAt.optional() }),
  z.object({ action: z.literal("accounts"), service: text }),
  z.object({ action: z.literal("authorize"), connectionId: text }),
  watchInput,
  z.object({ action: z.literal("unwatch"), sourceId: text }),
  z.object({ action: z.literal("finish"), result, plan: updatedPlan.optional() }),
]);

function parseAction(raw: unknown) {
  const parsed = actionSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (parsed.error.issues.some(issue => issue.path[0] === "at")) {
    throw new Error("Provide at as an ISO 8601 date and time with a time zone (Z or an offset).");
  }
  if (parsed.error.issues.some(issue => issue.path[0] === "match")) {
    throw new Error(watchMatchError);
  }
  throw new Error("Invalid tool arguments. Check the input schema.");
}

/** The main chat or one about a job. Also a Teams chat, which starts and reads web goals and leaves the rest to their pages. */
const inMainChat = (actor: GoalActor) => actor.app === "web" && parseWebThreadId(actor.threadId)?.conversation === null;
const goalPath = (actor: GoalActor, id: string) => actor.postTo ? goalUrl(actor.organizationId, id) : `/goals/${id}`;

async function unfinished(actor: GoalActor) {
  const room = goalRoom(actor.postTo);
  return (await listOwnGoals(actor)).filter(row => ["active", "paused"].includes(row.status) && (!room || goalRoom(row.board?.postTo) === room))
    .map(({ id, title, status, board }) => ({ title, status, path: goalPath(actor, id),
      ...(actor.postTo && { progress: board?.progress, waitingFor: board?.approval ?? board?.waitingFor }) }));
}

async function availableAccounts(actor: GoalActor, service: string) {
  const accounts = await listConnectionAccounts(actor.organizationId, service, actor.userId);
  return accounts.filter(a => a.status === "active" && (a.scope === "team" ? !actor.personalAccountsOnly : a.isOwner))
    .map(a => ({ connectionId: a.id, scope: a.scope, ...(a.scope === "team" || (actor.app === "web" ? !goalRoom(actor.postTo) : actor.threadId.startsWith("D")) ? { label: a.label } : {}) }));
}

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

/** Whether people besides the owner can read an approval card of this goal: in a Slack channel, a Teams group chat or channel, or a shared goal. */
async function cardIsShared(actor: GoalActor) {
  if (actor.app === "slack") return !actor.threadId.startsWith("D");
  return Boolean(goalRoom(actor.postTo) ?? await webGoalRoom({ ...actor, orgId: actor.organizationId }, actor.threadId));
}

/** An account as a card names it. An email in the name of a personal account keeps only its first letter and domain where others can read it. */
function accountLine({ provider, scope, label }: { provider: string; scope: string; label: string }, shared: boolean) {
  return provider + " · " + (shared && scope === "personal" ? label.replace(/([^\s@()<>"',;:])[^\s@()<>"',;:]*@(?=[^\s@]+\.[^\s@])/gu, "$1***@") : label);
}

async function review(actor: GoalActor, raw: unknown) {
  const input = parseAction(raw);
  if (inMainChat(actor) && input.action !== "start") return null;
  if (input.action === "start") {
    if (actor.app === "web" && !await isWebGoalsEnabled(actor.organizationId)) throw new Error("New web goals are disabled.");
    // Only the goal page can pause, resume or stop a goal.
    if (actor.postTo && !teamsSignInSettings() && isTeamsPlaceholderEmail((await db.query.user.findFirst({
      where: { id: actor.userId }, columns: { email: true },
    }))?.email)) throw new Error("This person has no web login and could not open the goal page to pause, resume or stop a goal. Offer a scheduled task instead.");
    if (actor.app === "slack" && input.visibility) throw new Error("Slack goals use the visibility of their thread.");
  }
  if (input.action === "watch") return (await planWatch(actor, input)).review;
  if (input.action !== "start" && input.action !== "cap" && input.action !== "authorize") return null;
  const rows = await listGoals(actor);
  if (input.action === "start" && actor.app === "web" && rows.length) throw new Error("Start a new conversation for another goal.");
  const existing = rows.find(row => ["active", "paused"].includes(row.status));
  if (input.action === "authorize") {
    if (!existing || existing.status !== "active" || existing.createdByUserId !== actor.userId) throw new Error("Only the creator can add an account.");
    const account = await selectedAccount(actor, input.connectionId);
    const grant = connectorFingerprint(null, account);
    const locale = await goalCardLocale(actor.userId, existing.title);
    const prompt = [addAccount[locale], ...await channelNotice(actor, locale, existing.board?.postTo), existing.title, accountLine(account, await cardIsShared(actor))].join("\n");
    return { actor, prompt, grant, pin: JSON.stringify([actor, existing.id, grant, prompt]) };
  }
  if (actor.wakeId) throw new Error("Only a person can authorize a goal or cap.");
  if (input.action === "start" && existing) throw new Error("Read the current goal before starting another.");
  if (input.action === "cap" && (!existing || (existing.createdByUserId !== actor.userId && !await db.query.member.findFirst({
    where: { id: actor.memberId, organizationId: actor.organizationId, userId: actor.userId, role: "admin" }, columns: { id: true },
  })))) throw new Error("Only the creator or a team admin can change the cap.");
  const locale = await goalCardLocale(actor.userId,
    ...(input.action === "start" ? [input.title, input.doneWhen, ...input.plan] : [existing!.title]));
  const [start, done, steps, cap, notice, off, change] = goalCardCopy[locale];
  const capMicros = creditsToMicros(input.capCredits, readCreditUsd());
  const grants: string[] = [];
  const lines = [input.action === "start" ? start : change, input.action === "start" ? input.title : existing!.title,
    billingEnabled() ? cap + " · " + input.capCredits : off];
  if (input.action === "start") {
    // The web card works this out from the number in its field.
    if (billingEnabled() && (actor.app === "slack" || actor.postTo)) lines.push(goalCapNote(locale, input.capCredits, !inMainChat(actor)));
    const [own, others] = goalAccountsNotice[locale];
    lines.push(done + " · " + input.doneWhen, steps, ...input.plan.map((step, i) => `${i + 1}. ${step}`),
      actor.app === "slack" ? notice : input.visibility === "org" || goalRoom(actor.postTo) ? others : own, ...await channelNotice(actor, locale));
    if (input.visibility === "org") lines.push(goalSharedNotice[locale]);
    // A card in the person's own chat has no other readers, whoever will read the goal.
    const shared = (input.visibility === "org" && !inMainChat(actor)) || await cardIsShared(actor);
    for (const id of input.connectionIds ?? []) {
      const account = await selectedAccount(actor, id);
      grants.push(connectorFingerprint(null, account));
      lines.push(accountLine(account, shared));
    }
  }
  const prompt = lines.join("\n");
  if (prompt.length > 2500) throw new Error("Shorten the plan to fit the approval card.");
  return { actor, prompt, grants, capMicros: BigInt(capMicros),
    pin: JSON.stringify([actor, existing?.id, input, capMicros, grants, prompt]) };
}

/** Resolve the destination before claiming the slot. If setup fails the ordinary tick still owns a due check. */
async function startWebCheck(ctx: ToolContext, threadId: string, id: string) {
  try {
    const { default: web } = await import("../channels/web");
    const channel = ctx.to(web, { threadId });
    await dispatchDueReminders(({ title, auth, text, occurrenceId }) =>
      channel.send(text, { title, auth, turnPolicy: "queue", idempotencyKey: occurrenceId }), new Date(), { reminderIds: [id] });
  } catch (error) {
    const errorType = error instanceof Error ? error.constructor.name : "Unknown";
    console.warn("Could not start the first web goal check immediately.", { errorType });
  }
}

/** A colleague's turn reads the goal and brings its next check forward. Null for every other speaker. */
async function colleagueRoom({ current }: MemberAuth, raw: unknown) {
  if (!current?.attributes.webParticipant) return null;
  const input = parseAction(raw), { orgId, userId, memberId } = sessionIdentity({ current });
  if (input.action !== "read" && input.action !== "check") throw new Error("Only the goal's owner can do this. A colleague can use read, and check to bring the next check forward.");
  const room = await webGoalRoom({ orgId, userId, memberId }, String(current.attributes.webThreadId));
  if (!room?.participant || room.share?.id !== current.attributes.webShare || !userId || !memberId) throw new Error("This person is no longer in the goal.");
  return { input, id: room.id, actor: { organizationId: orgId, userId, memberId } };
}

const goalDescription = "Manage a long-running goal in this conversation. Main web chat and Microsoft Teams allow only read and start. Read lists unfinished goals there, and people do the rest on the goal page at its path. After starting there, reply in one line with a Markdown link to the returned path. Read before starting. Settle what done means, a plan and total credits. Start shows them on a card for approval, so call it instead of writing the plan in chat. In a private web goal do not ask for accounts: checks can use the person’s own and the team’s. In Slack, or if others read the goal or its result, settle accounts too and pass connectionIds to start, from read with service there and accounts elsewhere. Request authorize only when an account is refused, and in Slack for a new account. Watch requires match plus sourceId, connectionId + triggerId, slackChannel or webhook name. Watch creates the webhook directly. No separate automation needed. It replaces the filter on that source. Update progress with what is pending and until when. Set at on update or check after each step unless a Gmail watch set it. Ask before the first email outside the company or a major plan change. Report only results, problems or decisions. Slow down after unanswered updates. Finish sends result and ends the turn.";

export const goalResumeGuidance = "Goals can change on the web or pause automatically. When asked to continue or resume in a goal conversation, call read first. If status is paused and mine is true, call resume. Leave active goals running. Say it resumed only after resume succeeds. On failure explain what is needed without sharing private details. Never undo someone else’s change on your own.";

const goalInput = z.object({
  ...watchInput.partial().shape,
  action: z.enum(["read", "start", "accounts", "authorize", "watch", "unwatch", "check", "update", "finish", "pause", "resume", "stop", "cap"]),
  visibility, title: title.optional(), doneWhen: doneWhen.optional(), capCredits: capCredits.optional(),
  plan: z.union([startPlan, updatedPlan]).optional().describe("Start with step names. On update or finish, omit plan to keep it or send all steps with done flags. Drop unused steps at finish."),
  connectionIds: z.array(text).optional(), service: text.optional(), at: checkTime.optional(),
  progress: progress.optional(), waitingFor: waitingFor.optional(), result: result.optional(),
});

// Providers expect a top-level object. Validate each action's required fields
// with the same discriminated schema at approval and execution.
export const goal = defineTool({
  description: goalDescription + " " + goalResumeGuidance,
  inputSchema: goalInput,
  approval: reviewedApproval("goal-target", async (raw, { session }) => {
    if (await colleagueRoom(session.auth, raw)) return null;
    const actor = await goalActor(session.auth);
    if (!actor) throw new Error("A verified web chat, Teams chat or internal Slack thread is required.");
    return review(actor, raw);
  }, ({ goalCap: chosen }, input) => {
    // The web plan card lets the person change the cap. They approve the plan with the number they see.
    if (chosen === undefined) return;
    return billingEnabled() && (input as { action?: unknown }).action === "start" && goalCap(String(chosen)) ? String(chosen) : null;
  }),
  async execute(raw, ctx) {
    const colleague = ctx.session.parent ? null : await colleagueRoom(ctx.session.auth, raw);
    if (colleague) {
      const { input, id, actor } = colleague;
      if (input.action === "check") await scheduleGoalCheck(actor.organizationId, id, input.at);
      const [goal] = await visibleGoals(actor, id);
      return goalView(goal.row);
    }
    const actor = await goalActor(ctx.session.auth);
    if (!actor || ctx.session.parent) throw new Error("A verified web chat, Teams chat or internal Slack thread is required.");
    const input = parseAction(raw);
    const main = inMainChat(actor);
    if (main && input.action === "accounts" && unifiedTurn(ctx.session)) return availableAccounts(actor, input.service);
    if (main && input.action !== "start") {
      const goals = await unfinished(actor);
      if (input.action === "read") return { goals, ...(input.service && { accounts: await availableAccounts(actor, input.service) }) };
      return { error: "Open the goal page to do this.", goals };
    }
    const rows = await listGoals(actor);
    const current = rows.find(row => ["active", "paused"].includes(row.status));
    if (input.action === "read") {
      const row = current ?? rows[0];
      if (!row) return { status: "none" };
      const mine = row.createdByUserId === actor.userId;
      return { ...await goalView(row), mine, ...await previousDeliveries(row, ctx.session.auth.current), ...(mine && { watches: await goalWatches(actor.organizationId, row.id) }) };
    }
    if (input.action === "watch") {
      const plan = await planWatch(actor, input);
      if (plan.review) (await claimReview("goal-target", actor, ctx))(plan.review.pin);
      return plan.save(ctx);
    }
    if (input.action === "accounts") return availableAccounts(actor, input.service);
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
      const chosen = goalCap(approved(reviewed.pin, input.action === "start") ?? "");
      const { grants } = reviewed;
      const capMicros = chosen ? BigInt(creditsToMicros(chosen, readCreditUsd())) : reviewed.capMicros;
      if (input.action === "start") {
        const place = main ? { ...actor, threadId: webConversationThreadId(actor.memberId, "goal-" + randomUUID()) } : actor;
        const row = await startGoal(place, {
          title: input.title, instruction: input.doneWhen, plan: input.plan, capMicros, visibility: input.visibility,
          protectHistory: input.visibility === "org" && await isUnifiedGoalsEnabled(actor.organizationId),
          transferGrants: main ? grants : undefined,
          // Started elsewhere, the first check does all the work.
          turn: main ? undefined : chargeAnchorId(ctx.session.auth, ctx.session.id, ctx.session.turn.id) ?? undefined,
          turnMinutes: readTurnLimits().minutes,
        });
        if (main) {
          await startWebCheck(ctx, place.threadId, row.id);
          return { ...await goalView(row), path: goalPath(actor, row.id) };
        }
        if (grants.length) goalAccounts.update(() => ({ id: row.id, grants }));
        return { ...await goalView(row), nextStep: "Do the first step now in this turn. Set the next check for when you need it." };
      }
      return goalView(await changeGoal(actor, current!.id, { action: "cap", capMicros }, syncSubscription));
    }
    if (!current) throw new Error("No unfinished goal in this thread.");
    if (input.action === "unwatch") return stopWatch(actor, current.id, input.sourceId);
    if (input.action === "finish" && actor.app === "slack" && await hasSlackReview(ctx.session, ctx.session.turn.id)) {
      throw new Error("Cannot post a goal result while this reply requires review.");
    }
    if (input.action === "resume" && actor.app === "slack" && !actor.wakeId && current.status === "paused" && current.createdByUserId === actor.userId) {
      await requireSlackWatchAccess(actor.organizationId, actor.memberId, current.id);
    }
    const changed = await changeGoal(actor, current.id, input, syncSubscription);
    if (input.action === "resume") await clearDeniedSlackWatches(current.id);
    if (input.action === "finish") {
      // Keep the reply tied to the owner's message, leaving the ordinary reply ID free for files.
      const attrs = ctx.session.auth.current!.attributes;
      const source = actor.wakeId ? attrs.scheduledSegmentId : webReplyPrefix(typeof attrs.webMessageId === "string" ? attrs.webMessageId : "") + current.id;
      let posted = false;
      try {
        await postGoalReply(actor, input.result, `${source}:result`);
        posted = true;
      } catch (error) {
        if (actor.app === "slack" && (error instanceof RefusedDelivery || error instanceof SlackRateLimited)) {
          return { id: current.id, status: changed.status, delivery: "refused", result: input.result,
            nextStep: "Slack refused the post. Reply with the complete result now, without calling finish again." };
        }
        // The goal is already closed. An uncertain send must not trigger another copy.
        console.warn("Goal result delivery could not be confirmed.");
      }
      if (actor.app === "web") await notifyWebGoal(current.id, "finished");
      return { id: current.id, status: changed.status, resultPosted: posted };
    }
    // A check ends as soon as its goal pauses, before it could reply.
    if (input.action === "pause" && actor.wakeId) await postGoalPaused(current.id, "asked");
    if (actor.app === "web") {
      if (changed.startedWaiting) await notifyWebGoal(current.id, "waiting");
      if (input.action === "update" && changed.board?.waitingFor) await askInTeams(current.id);
    }
    return goalView(changed);
  },
  endsTurn: output => "resultPosted" in output,
});

export async function goalTools(ctx: DynamicContext) {
  if (ctx.session.parent) return null;
  if (ctx.session.auth.current?.authenticator === "waka-web") {
    // Keep the same tool definition for both speakers. Its execution checks who asks.
    if (ctx.session.auth.current.attributes.webAudience) return { goal };
    const actor = await goalActor(ctx.session.auth);
    return actor && (actor.wakeId || await isWebGoalsEnabled(actor.organizationId) ||
      (!inMainChat(actor) && (await listGoals(actor)).some(row => ["active", "paused"].includes(row.status)))) ? { goal } : null;
  }
  const actor = await goalActor(ctx.session.auth, await turnChatAudience(ctx));
  if (!actor) return null;
  return actor.wakeId || await (actor.app === "web" ? isWebGoalsEnabled : isSlackGoalsEnabled)(actor.organizationId) ? { goal } : null;
}

export default defineDynamic(ctx => unifiedTurn(ctx) ? null : goalTools(ctx));

export const goalWork = {
  ...goal,
  description: goalDescription
    .replace("Main web chat and Microsoft Teams allow only read and start. Read lists unfinished goals there, and people do the rest on the goal page at its path.", "Main web chat and Microsoft Teams allow only start and accounts here.")
    .replace("Read before starting.", "Read tasks before starting.")
    .replace("from read with service there and accounts elsewhere", "from accounts with service")
    + " Use tasks to read goals and manage their status.",
  inputSchema: goalInput.extend({ action: goalInput.shape.action.exclude(["read", "pause", "resume", "stop"]) }),
};
