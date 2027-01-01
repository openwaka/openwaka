import { mapApiReminderToDemo } from "../../lib/api/reminder-view-model";
import { resolveTaskPauseState } from "../../lib/unified-goals";
import { unifiedTurn } from "../lib/task-rollout";
import { gmailReplyRead } from "../integrations/connectors";
import { watchGmailReply } from "../lib/gmail-follow-up";
import { sameMemberResponder } from "../lib/approval-ux";
import {
  canResendTo,
  createReminder,
  db,
  describeInstant,
  effectiveContextMode,
  ensureChat,
  localNow,
  lockNextStepActionInTx,
  MIN_INTERVAL_MINUTES,
  minIntervalMinutesForEnv,
  onceInstant,
  parseScheduleInput,
  readNextStepActionSet,
  readParts,
  requireRow,
  resolveTimeZone,
  scheduleFromColumns,
  scheduleToInput,
  tables,
  transaction,
  updateNextStepScheduleState,
  parseWebThreadId,
  webThreadId,
  whereSql,
  type Database,
  type StoredNextStepActionSet,
} from "@waka/db";
import { formatMinuteOfDay, formatScheduleCadence, formatScheduleConfirmedSummary, type NextStepScheduleAction, type NextStepScheduleSpec } from "@waka/protocol/next-step-actions";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  assertLockedReminderUpdateAllowed, assertNoRequestedRun, canManageReminder, contextModeFor, destinationSelect, INSTRUCTION_MAX, isCreatorOnlyTask,
  LockedReminderUpdateRejection, parseAisaBudgetMicros, prepareReminderUpdate, textField, TITLE_MAX, visibleReminderWhere, type ReminderActor,
} from "@waka/db/reminder-management";
import { nextSlotAfter, wallClock, type Schedule } from "@waka/db/reminder-schedule";
import { defineState } from "eve/context";
import { calls, deliveries } from "eve/events";
import { defineDynamic, defineTool, type DynamicContext, type DynamicToolSet, type ToolContext } from "eve/tools";
import { z } from "zod";

import { aisaTurnLimitMicros } from "../../lib/aisa-limit";
import { aisaPrice } from "../../lib/aisa-price";
import { linkJobTask, threadExists } from "../../lib/jobs";
import { cancelTrackedReminder, captureReminderCreated, editTrackedReminder } from "../../lib/reminder-analytics";
import { resendResult } from "../lib/resend-result";
import { loadReminderRuns, runReminderNowForOrg } from "../../lib/api/reminders-api";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { reminderCopy, reminderDestination, type ReminderRoom } from "../../lib/reminder-destination";
import { internalTaskRoom, reminderRoom } from "../lib/reminder-room";
import { withRoomAccess } from "../lib/room-access";
import { isDeliveryChannel, type DeliveryChannel } from "../../lib/channels-data";
import { LOCALES, type Locale } from "../../lib/locale";
import { reminderQuestion } from "../../lib/reminder-question";
import { formatAisaUsd, latestTurnAisaQuote, type LatestAisaQuote } from "./aisa";
import { chatAudience, teamRefusal, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { claimReview, optionalReviewResponse, pinReview, reviewedApproval, reviewResponse } from "../lib/reviewed-change";
import { checkOwnTool, withReason, type DecisionContext, type OwnCall } from "../lib/connector-judge";
import { reviewLimit, type ReviewReason } from "../lib/connector-approval-copy";
import { stableJson } from "../lib/connector-batch";
import { endsConsents, MAX_TASK_ACTIONS } from "../lib/scheduled-consent";
import { consentSection } from "../lib/scheduled-consent-copy";
import { approvedActionsOf } from "../lib/scheduled-consent-run";
import { clearTaskConsents, keepTaskConsents, readTaskConsents, replaceTaskConsents, type TaskConsent } from "../lib/scheduled-consent-store";
import { taskAction, taskActionReview, type ReviewedTaskAction } from "../integrations/connectors";
import { connectorGrant } from "../../lib/connector-approval-target";
import { SETTINGS_LABELS, settingsPrompt } from "../lib/settings-approval-copy";
import { settingsActor, verifiedChat } from "../lib/verified-chat";
import { resolveTeamsPlace, teamsPlaceLabel, TeamsReachError, teamsSource, type TeamsPlace } from "../lib/teams-reach";
import { readTeamsDestination, teamsDestination } from "../lib/teams-scheduled";
import { memberPreferences } from "../lib/member-preferences";
import { reminderChannelNames, reminderChatOf } from "../lib/identity";
import { scheduleDestination, type SlackDestination } from "../lib/slack-post";
import { checkSlackScheduledMember } from "../lib/slack-auth";
import { currentImessageLink } from "../lib/imessage-auth";
import { currentTelegramLink } from "../lib/telegram-auth";
import { checkScheduledRecipient } from "../lib/whatsapp-auth";
import { rememberSlackDocOwner } from "../lib/slack-doc-owner";
import { verifiedExternalSlackRoom, isExternalSlackSender, memberScope, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";
import {
  NEXT_STEP_ACTION_MEMBER_ATTR,
  NEXT_STEP_ACTION_ORG_ATTR,
  NEXT_STEP_ACTION_TOKEN_ATTR,
  trackNextStepScheduleCreated,
} from "../lib/next-step-dispatch";
import { syncNextStepMessage } from "../lib/next-step-notify";

const destinationPrefix = { en: "Destination: ", zh: "发送位置：", "pt-BR": "Destino: ", de: "Ziel: " };
const movedPrefix = { en: "New destination: ", zh: "新发送位置：", "pt-BR": "Novo destino: ", de: "Neues Ziel: " };
const nextRunPrefix = { en: "Next run: ", zh: "下次运行：", "pt-BR": "Próxima execução: ", de: "Nächste Ausführung: " };
const noRun = { en: "No upcoming run", zh: "暂无下次运行", "pt-BR": "Sem próxima execução", de: "Keine nächste Ausführung" };

function postLabel(post: PostDestination, locale: Locale) {
  const name = post.place ? teamsPlaceLabel(post.place, locale, true) : post.label;
  return reminderDestination(post.place ? "teams" : "slack", locale, { name, thread: false, preview: post.preview });
}

// Persist the channel shown in the approval across Eve steps. A name can be reassigned before the click.
type PostDestination = SlackDestination & { place?: TeamsPlace };
const postDestinations = defineState<{ turnId: string; calls: Record<string, PostDestination & { taskId?: string }> }>(
  "waka.reminders.slackDestinations", () => ({ turnId: "", calls: {} }),
);

async function teamsPostDestination(auth: MemberAuth, requested: string, pinned?: PostDestination): Promise<PostDestination> {
  const signal = AbortSignal.timeout(60_000);
  const source = await teamsSource(auth, signal).catch(() => undefined);
  if (!source) throw new Error("This Teams conversation could not be verified.");
  const { place, attrs } = await resolveTeamsPlace(source, requested, signal, pinned?.place ? { pinned: pinned.place.id } : { posting: true }).catch(error => {
    throw error instanceof TeamsReachError ? error : new Error("Teams could not be checked. Try again shortly.");
  });
  const target = teamsDestination({ ...attrs, teamsReplyToId: "" }, true);
  if (!target || (pinned && (pinned.requested !== requested || pinned.channelId !== target.channelId))) {
    throw new Error("The approved Teams destination changed. Request a new approval.");
  }
  return { requested, channelId: target.channelId, connectionId: source.ids.teamsConnectionId, label: "", place: pinned?.place ?? place };
}

function postDestination(auth: MemberAuth, requested: string, pinned?: PostDestination): Promise<PostDestination> {
  return auth.current?.authenticator === "waka-teams" ? teamsPostDestination(auth, requested, pinned) : scheduleDestination(auth, requested, pinned);
}

async function pinDestination(auth: MemberAuth, requested: string, turnId: string, callId: string, taskId?: string) {
  const state = postDestinations.get();
  const pinned = state.turnId === turnId ? state.calls[callId] : undefined;
  if (pinned && pinned.taskId !== taskId) throw new Error("Request a new destination approval.");
  const target = await postDestination(auth, requested, pinned);
  postDestinations.update(previous => ({
    turnId, calls: { ...(previous.turnId === turnId && previous.calls), [callId]: pinned ?? { ...target, taskId } },
  }));
  return target;
}

const scheduleQuestion = {
  en: (title: string) => `Schedule “${title}”?`,
  zh: (title: string) => `安排「${title}」吗？`,
  "pt-BR": (title: string) => `Agendar “${title}”?`,
  de: (title: string) => `„${title}“ planen?`,
};

const updateQuestion = {
  en: (title: string) => `Update “${title}”?`,
  zh: (title: string) => `更新「${title}」吗？`,
  "pt-BR": (title: string) => `Atualizar “${title}”?`,
  de: (title: string) => `„${title}“ aktualisieren?`,
};

const cancelQuestion = {
  en: (title: string) => `Permanently cancel ${title}?`,
  zh: (title: string) => `永久取消「${title}」吗？`,
  "pt-BR": (title: string) => `Cancelar “${title}” permanentemente?`,
  de: (title: string) => `„${title}“ endgültig abbrechen?`,
};

export const quotePromptLine = {
  en: (quote: LatestAisaQuote) =>
    quote.mayExceedEstimate
      ? `Latest AIsa quote: ~${aisaPrice(quote.totalMicros, "en")} (actual cost may be higher)`
      : `Latest AIsa quote: ${aisaPrice(quote.totalMicros, "en")}`,
  zh: (quote: LatestAisaQuote) =>
    quote.mayExceedEstimate
      ? `本次询价：约 ${aisaPrice(quote.totalMicros, "zh")}（实扣可能更高）`
      : `本次询价：${aisaPrice(quote.totalMicros, "zh")}`,
  "pt-BR": (quote: LatestAisaQuote) =>
    quote.mayExceedEstimate
      ? `Cotação AIsa atual: ~${aisaPrice(quote.totalMicros, "pt-BR")} (o custo real pode ser maior)`
      : `Cotação AIsa atual: ${aisaPrice(quote.totalMicros, "pt-BR")}`,
  de: (quote: LatestAisaQuote) =>
    quote.mayExceedEstimate
      ? `Aktuelle AIsa-Kostenschätzung: ca. ${aisaPrice(quote.totalMicros, "de")} (die tatsächlichen Kosten können höher sein)`
      : `Aktuelle AIsa-Kostenschätzung: ${aisaPrice(quote.totalMicros, "de")}`,
};

export const budgetPromptLine = {
  en: (micros: number) =>
    micros === 0
      ? `AIsa data budget: ${aisaPrice(0, "en")} per run (paid calls blocked)`
      : `AIsa data budget: up to ${aisaPrice(micros, "en")} per run`,
  zh: (micros: number) =>
    micros === 0
      ? `AIsa 数据预算：每次 ${aisaPrice(0, "zh")}（禁止付费调用）`
      : `AIsa 数据预算：每次最多 ${aisaPrice(micros, "zh")}`,
  "pt-BR": (micros: number) =>
    micros === 0
      ? `Orçamento de dados AIsa: ${aisaPrice(0, "pt-BR")} por execução (chamadas pagas bloqueadas)`
      : `Orçamento de dados AIsa: até ${aisaPrice(micros, "pt-BR")} por execução`,
  de: (micros: number) =>
    micros === 0
      ? `AIsa-Datenbudget: ${aisaPrice(0, "de")} pro Ausführung (kostenpflichtige Aufrufe gesperrt)`
      : `AIsa-Datenbudget: bis zu ${aisaPrice(micros, "de")} pro Ausführung`,
};

export const defaultBudgetPromptLine = {
  en: (limit: string) => `AIsa data budget: default automatic limit (up to ${limit}/run)`,
  zh: (limit: string) => `AIsa 数据预算：默认自动上限（每次运行最多 ${limit}）`,
  "pt-BR": (limit: string) => `Orçamento de dados AIsa: limite automático padrão (até ${limit}/execução)`,
  de: (limit: string) => `AIsa-Datenbudget: automatisches Standardlimit (bis zu ${limit} pro Ausführung)`,
};

const updateVisibilityLine = {
  en: (v: "org" | "personal") => (v === "org" ? "Visibility: team" : "Visibility: personal"),
  zh: (v: "org" | "personal") => (v === "org" ? "可见范围：团队任务" : "可见范围：个人任务"),
  "pt-BR": (v: "org" | "personal") => (v === "org" ? "Visibilidade: equipe" : "Visibilidade: pessoal"),
  de: (v: "org" | "personal") => (v === "org" ? "Sichtbarkeit: Team" : "Sichtbarkeit: persönlich"),
};

const updateResumeLine = {
  en: "Status: active",
  zh: "状态：恢复运行",
  "pt-BR": "Status: ativo",
  de: "Status: aktiv",
};

const updateScheduleLine = {
  en: (summary: string) => `New schedule: ${summary}`,
  zh: (summary: string) => `新计划：${summary}`,
  "pt-BR": (summary: string) => `Novo agendamento: ${summary}`,
  de: (summary: string) => `Neuer Zeitplan: ${summary}`,
};

const onceLabel = {
  en: "Once",
  zh: "单次",
  "pt-BR": "Uma vez",
  de: "Einmalig",
};

const firstRunPrefix = {
  en: "First run: ",
  zh: "首次：",
  "pt-BR": "Primeira execução: ",
  de: "Erste Ausführung: ",
};

/** Without a start time the first run comes one interval after the approval. */
const fromApproval = {
  en: ", counted from your approval",
  zh: "，从批准时算起",
  "pt-BR": ", a partir da aprovação",
  de: ", ab der Freigabe",
};

const weekdayLabels = {
  zh: ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"],
  "pt-BR": ["", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb.", "dom."],
  de: ["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
  en: ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
} as const;

/** Human-readable schedule summary for approval cards (pure Node, mirrors console `describeSchedule`). */
export function formatScheduleSummary(schedule: Schedule, locale: "en" | "zh" | "pt-BR" | "de"): string {
  const zh = locale === "zh";
  if (schedule.kind === "once") {
    const at = schedule.at.replace("T", " ");
    return zh ? `${at} 一次` : locale === "pt-BR" ? `Uma vez em ${at}` : locale === "de" ? `Einmalig am ${at}` : `Once at ${at}`;
  }
  if (schedule.kind === "interval") {
    const every = schedule.everyMinutes;
    if (locale === "de") {
      if (every === 60) return "Stündlich";
      return every % 60 === 0 ? `Alle ${every / 60} Std.` : `Alle ${every} Min.`;
    }
    const span = every % 60 === 0 ? (zh ? `${every / 60} 小时` : `${every / 60} h`) : zh ? `${every} 分钟` : `${every} min`;
    return zh ? `每 ${span}` : locale === "pt-BR" ? `A cada ${span}` : `Every ${span}`;
  }
  const hhmm = `${String(Math.floor(schedule.minuteOfDay / 60)).padStart(2, "0")}:${String(schedule.minuteOfDay % 60).padStart(2, "0")}`;
  if (schedule.kind === "monthly") {
    return zh
      ? `每月 ${schedule.dayOfMonth} 日 ${hhmm}`
      : locale === "pt-BR"
        ? `Todo mês no dia ${schedule.dayOfMonth} às ${hhmm}`
        : locale === "de"
          ? `Monatlich am ${schedule.dayOfMonth}. um ${hhmm} Uhr`
          : `Monthly on day ${schedule.dayOfMonth} ${hhmm}`;
  }
  const sorted = [...schedule.weekdays].sort((a, b) => a - b);
  const key = sorted.join(",");
  if (key === "1,2,3,4,5,6,7") {
    return zh ? `每天 ${hhmm}` : locale === "pt-BR" ? `Todos os dias às ${hhmm}` : locale === "de" ? `Täglich um ${hhmm} Uhr` : `Every day ${hhmm}`;
  }
  if (key === "1,2,3,4,5") {
    return zh ? `每个工作日 ${hhmm}` : locale === "pt-BR" ? `De segunda a sexta às ${hhmm}` : locale === "de" ? `Montag bis Freitag um ${hhmm} Uhr` : `Every weekday ${hhmm}`;
  }
  const days = sorted.map((day) => weekdayLabels[locale][day] ?? "").filter(Boolean).join(zh ? "、" : ", ");
  return zh ? `每${days} ${hhmm}` : locale === "pt-BR" ? `Toda semana: ${days} às ${hhmm}` : locale === "de" ? `Wöchentlich: ${days} um ${hhmm} Uhr` : `Every ${days} ${hhmm}`;
}

function formatScheduleTiming(
  schedule: Schedule,
  nextRunAt: Date | null,
  timeZone: string,
  promptLocale: "en" | "zh" | "pt-BR" | "de",
  startAt: string | undefined,
): string {
  if (!nextRunAt) return formatScheduleSummary(schedule, promptLocale);
  // Without a start time the first run counts from the approval, so a clock time here would be wrong by then.
  if (schedule.kind === "interval" && !startAt) {
    return `${formatScheduleSummary(schedule, promptLocale)}${fromApproval[promptLocale]}`;
  }
  const when = formatRun(nextRunAt, timeZone, promptLocale);
  return schedule.kind === "once"
    ? `${onceLabel[promptLocale]} · ${when}`
    : `${formatScheduleSummary(schedule, promptLocale)} · ${firstRunPrefix[promptLocale]}${when}`;
}

function formatRun(at: Date, timeZone: string, locale: Locale) {
  const when = new Intl.DateTimeFormat(locale, {
    weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", timeZone,
  }).format(at);
  return `${when} (${timeZone})`;
}

function movedNote(schedule: Schedule | null, timeZone: string, reviewedAt: Date, saved: Date | null) {
  const shown = schedule && nextSlotAfter(schedule, timeZone, reviewedAt);
  if (shown && saved && saved > shown) {
    return `The approved time passed. Tell the user the first run moved to ${describeInstant(saved, timeZone)}.`;
  }
}

function timingSchema(minInterval: number) {
  return {
    kind: z.enum(["once", "weekly", "monthly", "interval"]),
    at: z.string().optional(),
    time: z.string().optional(),
    weekdays: z.array(z.number().int().min(1).max(7)).optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    everyMinutes: z.number().int().min(minInterval).optional(),
  };
}
const visibility = z.enum(["personal", "org"]);
const contextMode = z.enum(["conversation", "task"]);
const aisaBudgetUsd = z.number().finite().min(0);
const TITLE_LIMIT = `Up to ${TITLE_MAX} characters.`;
// Unasked, the model wrote "in Chinese" into almost every task, and that beat the team's reply language.
const INSTRUCTION_GUIDE = `Up to ${INSTRUCTION_MAX} characters. Put longer reference material in a workspace file or Doc and name it here. ` +
  "Write in the person's language. Include names, exact conditions and completion criteria. For email include the sending account and thread ID. Specify a language only if requested.";

const WITHOUT_ADVANCE_APPROVAL =
  "For a single connector step that needs approval, a run in the creator's private chat can show an approval card. " +
  "Runs in channels, groups and iMessage skip that step.";

const taskActions = (more = "") => z.array(taskAction).max(MAX_TASK_ACTIONS).optional().describe(
  "List only connector actions to approve in advance for this task. Never list forwarding, deleting or paying. " +
  "Take names from the action's schema. fixed: exact inputs that stay the same, always including who receives or can open something. " +
  "variable: names of inputs each run writes, such as body. " +
  "If a step cannot be approved in advance or the person wants to decide at run time, leave it out of actions. " +
  "For delivery to the creator's private chat (web, Slack DM, Teams one-to-one, Telegram or WhatsApp), keep the single app action in the instruction. " +
  "Instruct the run to call integration_execute (askFirst: true for requested review) so the creator gets an approval card at that step. Do not substitute a reminder or a request for a chat reply. " +
  "In channels, groups and iMessage, runs skip steps that still need approval. In any chat this also applies to batches, custom APIs, custom MCP tools, ads and social media tools. " +
  "Tell the person up front which steps will ask and which will be skipped." + more,
);

type Posts = "slack" | "teams" | undefined;
/** The place named for new posts, whichever platform the conversation is on. */
function postTarget(input: Record<string, unknown>) {
  const value = input.slackChannel ?? input.teamsRoom;
  return typeof value === "string" ? value : undefined;
}
function newTaskSchema(minInterval: number, posts: Posts) {
  return z.object({
    ...timingSchema(minInterval),
    title: z.string().describe(TITLE_LIMIT),
    instruction: z.string().describe(INSTRUCTION_GUIDE),
    visibility: visibility.optional(),
    contextMode: contextMode.optional(),
    aisaBudgetUsd: aisaBudgetUsd.optional(),
    actions: taskActions(),
    gmailReply: z.object({ account: z.string().trim().min(1), threadId: z.string().trim().min(1).max(512) }).strict().optional()
      .describe("For a personal one-off reminder only if an email goes unanswered, pass the sending Gmail account label and exact threadId. A genuine reply ends this reminder early and notifies its creator. Omit for payments or other conditions."),
    ...(posts === "teams" && { teamsRoom: z.string().trim().min(1).max(300).optional().describe(
      'Only for an explicit request to post each run as a new message in a Teams channel or group chat. Use "current" for a new post here, or a channel name, "Team › Channel" or an ID from list_teams_rooms. Always a team (org, task mode) task. Omit to keep this thread or chat.',
    ) }),
    ...(posts === "slack" && { slackChannel: z.string().trim().min(1).max(120).optional().describe(
      'Only for explicit new top-level Slack posts on each run. Use "current" for this channel or specify a joined channel by #name, ID or <#C...|name>. No DM targets. Always a team (org, task mode) task. Omit to keep this thread or DM.',
    ) }),
  }).strict();
}
type NewTaskInput = z.infer<ReturnType<typeof newTaskSchema>>;
const taskId = z.object({ id: z.string().trim().min(1) }).strict();
function updateTaskSchema(minInterval: number, posts: Posts) {
  return taskId.extend({
    title: z.string().optional().describe(TITLE_LIMIT),
    instruction: z.string().optional().describe(INSTRUCTION_GUIDE),
    status: z.enum(["paused", "active"]).optional(),
    visibility: visibility.optional(),
    contextMode: contextMode.optional(),
    schedule: z.object(timingSchema(minInterval)).strict().optional(),
    aisaBudgetUsd: aisaBudgetUsd.nullable().optional(),
    actions: taskActions(" A new instruction or visibility ends the approved actions. In the same call, pass the ones still needed, from list_scheduled_tasks. [] ends them all."),
    ...(posts === "teams" && { teamsRoom: z.string().trim().min(1).max(300).optional().describe(
      'Move an existing Teams team task to post a new message on each run in this channel or group chat ("current") or another one from list_teams_rooms. Cannot move to a private chat or across platforms.',
    ) }),
    ...(posts === "slack" && { slackChannel: z.string().trim().min(1).max(120).optional().describe(
      'Move an existing Slack team task to post top-level in this channel ("current") or another joined Slack channel (#name, ID or <#C...|name>). Cannot move to a DM or across platforms.',
    ) }),
  });
}
const runNowInput = taskId.extend({
  language: z.enum(LOCALES).optional().describe("Language the person is writing in."),
  resendRunId: z.string().trim().min(1).optional().describe("For Send again only, the exact saved run ID from list_scheduled_tasks with savedResults=true. Omitting it runs the whole task again."),
}).strict();
const reschedule = taskId.extend({ schedule: z.object(timingSchema(MIN_INTERVAL_MINUTES)).strict() }).strict();

function intervalFloorError(minInterval: number): string {
  const hobbyNote = minInterval > MIN_INTERVAL_MINUTES ? " (this Vercel Hobby deployment polls every 15 minutes)" : "";
  return `everyMinutes must be at least ${minInterval}${hobbyNote}.`;
}

function usdToBudgetMicros(value: number | null | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = parseAisaBudgetMicros(Math.round(value * 1_000_000));
  if (!parsed.ok) throw new Error("aisaBudgetUsd must be a non-negative number.");
  return parsed.value;
}

const UPDATE_APPROVAL_REQUIRED =
  "Updating a scheduled task's instruction, schedule, destination, visibility, active status, or raising its AIsa data budget requires the user's approval.";

function budgetIncreased(existingMicros: number | null, nextMicros: number | null): boolean {
  if (existingMicros === nextMicros) return false;
  // 0 blocks paid AIsa calls; null restores default automatic paid spending (aisaTurnLimitMicros per run).
  if (existingMicros === 0) return nextMicros !== 0;
  // Replacing the default with any positive explicit cap always asks, even one below the default.
  if (existingMicros === null) return nextMicros !== null && nextMicros > 0;
  // Moving from an explicit cap below the default back to null raises the per-run ceiling.
  if (nextMicros === null) return existingMicros < aisaTurnLimitMicros();
  return nextMicros > existingMicros;
}

type TaskPatch = Extract<Awaited<ReturnType<typeof prepareReminderUpdate>>, { ok: true }>["patch"];

/** A past one-off stays put until the same reminder has a new future slot. Also checked under the row lock. */
function prepareDiscussionEdit(row: Parameters<typeof onceInstant>[0] & { status: string }, patch: TaskPatch, now: Date) {
  if (row.kind !== "once") return;
  const at = onceInstant(row);
  if (patch.schedule?.kind === "once") {
    const next = nextSlotAfter(patch.schedule, row.timeZone, now);
    if (!next) throw new Error("Provide a future time for this reminder.");
    if (row.status === "active" && next.getTime() === at?.getTime()) {
      patch.schedule = undefined;
      if (patch.status === "active") patch.status = undefined;
    }
    if (row.status === "paused" && at && at <= now) patch.status = "active";
  } else if (row.status === "completed" || (at && at <= now)) {
    if (patch.schedule || patch.status) throw new Error("Ask for a future time before resuming this reminder.");
  }
}

/** A higher spending limit, changing a task with a positive budget, restoring a one-off's ability to reschedule itself or changing visibility always asks. */
function updatePolicy(existing: Pick<Task, "aisaBudgetMicros" | "status" | "visibility" | "kind">, patch: TaskPatch, moves: boolean) {
  const budget = patch.aisaBudgetMicros === undefined ? existing.aisaBudgetMicros : patch.aisaBudgetMicros;
  if (budgetIncreased(existing.aisaBudgetMicros, budget) ||
      (existing.kind === "once" && hasExplicitPositiveBudget(existing) && budget === null) ||
      (patch.visibility !== undefined && patch.visibility !== existing.visibility)) return "user-approval";
  if (moves || patch.instruction !== undefined || patch.schedule || (patch.status === "active" && existing.status !== "active")) {
    return budget !== null && budget > 0 ? "user-approval" : "check";
  }
  return "not-applicable";
}

const listsActions = (input: unknown) => Boolean((input as { actions?: unknown[] } | undefined)?.actions?.length);

/** What a card with actions promises: the task they are for and each account, setting and input as they are now. */
function actionsPin(task: unknown[], reviewed: ReviewedTaskAction[]) {
  return stableJson([task, reviewed.map(({ consent, account, policy }) => [consent, connectorGrant(account), policy])]);
}

/** A person approves only what they can read in full. */
function requireWholeCard(prompt: string, channel: string) {
  const limit = reviewLimit(channel);
  if (prompt.length > limit) {
    throw new Error(`This card has ${prompt.length} characters and this chat shows at most ${limit}, so nothing was saved. Offer the person a choice: ask for this task in the web chat, where the whole card fits, or save it here without actions. ${WITHOUT_ADVANCE_APPROVAL}`);
  }
}

async function reviewActions(session: ToolContext["session"], signal: AbortSignal, visibility: "org" | "personal",
  proposals: z.infer<typeof taskAction>[] | undefined, held: TaskConsent[] = []) {
  if (!proposals?.length && !held.length) return [];
  if (!await verifiedChat(session.auth)) throw new Error("Actions for a task can only be approved in a verified internal chat. Leave out actions here.");
  const connectors = taskActionReview(session);
  if (!connectors) throw new Error("Connected accounts are not available on this deployment. Leave out actions.");
  return proposals ? connectors.review(session.auth, proposals, visibility, signal) : connectors.kept(session.auth, held, visibility, signal);
}

const related = { chat: { columns: destinationSelect }, createdBy: { columns: { name: true } } } as const;
type Task = Awaited<ReturnType<typeof lookup>>;

const PERSONAL_TASK_DIRECT_CHAT_ERROR = 'Personal tasks require a direct chat. Use visibility "org" for a team task in a shared conversation.';

const PREVIEW_REQUIRES_MEMBER = "New posts require DM preview. Ask a workspace member to create this task or an admin to enable auto-send for new posts.";

async function reminderActor(auth: MemberAuth, visibility?: "org" | "personal", creating = false, post?: PostDestination) {
  const scope = memberScope(auth);
  const attrs = auth.current?.attributes;
  const destination = reminderChatOf(auth.current);
  if (!scope || !destination || attrs?.scheduledOccurrenceId) throw new Error("A linked member's chat is required to manage reminders.");
  // A side conversation cannot be a task destination. In particular, a late tool must not recreate its deleted chat.
  const web = parseWebThreadId(destination.channelId);
  if (scope.memberId && (web?.conversation || web?.taskId)) destination.channelId = webThreadId(scope.memberId);
  if (post) {
    if (destination.platform !== "slack" && destination.platform !== "teams") throw new Error("A Slack or Teams session is required.");
    destination.channelId = post.channelId;
    destination.chatType = "group";
  }
  if (isExternalSlackSender(auth)) {
    const verified = await verifiedExternalSlackRoom(auth);
    if (!verified || destination.platform !== "slack") throw new Error("External Slack access is no longer available.");
    if (visibility === "personal") throw new Error(PERSONAL_TASK_DIRECT_CHAT_ERROR);
    if (creating && verified.policy.newPostsMode !== "auto") throw new Error(PREVIEW_REQUIRES_MEMBER);
    const [team, channel] = verified.room;
    const organizationId = scope.orgId;
    const installation = await db.query.slackConnection.findFirst({
      where: { organizationId, slackTeamId: team }, columns: { id: true },
      with: { organization: { columns: { timeZone: true } } },
    }).then(requireRow);
    if (post && (channel !== post.channelId || installation.id !== post.connectionId)) throw new Error("Slack destination changed.");
    // A team-owned destination uses the installation as its root. Reinstalling cannot inherit old tasks.
    const chat = await ensureChat({ ...destination, organizationId, threadRootId: installation.id });
    const chats = await db.query.chat.findMany({
      where: { organizationId, platform: "slack", threadRootId: installation.id, OR: [{ channelId: channel }, { channelId: { like: channel + ":%" } }] },
      columns: { id: true },
    });
    return { teamOnly: true, organizationId, userId: null, slackChatIds: chats.map(c => c.id),
      timeZone: resolveTimeZone(null, installation.organization.timeZone), chatId: chat.id, installationId: installation.id };
  }
  if (!scope.userId || !scope.memberId) throw new Error("A linked member's chat is required to manage reminders.");
  const room = await chatAudience(auth);
  const { audience } = room;
  if (!room.teamAllowed) throw new Error(teamRefusal(room));
  if (audience !== "direct" && visibility === "personal") throw new Error(PERSONAL_TASK_DIRECT_CHAT_ERROR);
  switch (destination.platform) {
    case "telegram":
      if (typeof attrs?.telegramUserId !== "string" || !await currentTelegramLink(auth.current, attrs.telegramUserId)) {
        throw new Error("Your Telegram account is no longer linked.");
      }
      break;
    case "imessage":
      if (!await currentImessageLink(auth.current)) throw new Error("Your iMessage number is no longer linked.");
      break;
    case "slack":
      await checkSlackScheduledMember(scope.orgId, scope.userId, scope.memberId);
      break;
    case "whatsapp":
      if (typeof attrs?.waUserId !== "string") throw new Error("A linked member's WhatsApp chat is required to manage reminders.");
      await checkScheduledRecipient({ ...scope, userId: scope.userId, memberId: scope.memberId, waUserId: attrs.waUserId, threadId: destination.channelId });
      break;
    case "web":
      if (!await threadExists(destination.channelId)) throw new Error("This conversation was deleted.");
      break;
  }
  const member = await db.query.member
    .findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { role: true },
      with: { user: { columns: { timeZone: true } }, organization: { columns: { timeZone: true } } },
    })
    .then(requireRow);
  const chat = await ensureChat({ ...destination, organizationId: scope.orgId, threadRootId: scope.memberId });
  return { room, teamOnly: audience !== "direct", organizationId: scope.orgId, userId: scope.userId, role: member.role, timeZone: resolveTimeZone(member.user.timeZone, member.organization.timeZone), chatId: chat.id };
}

async function lookup(actor: ReminderActor & { teamOnly?: boolean }, id: string) {
  const row = await db.query.reminder.findFirst({ where: { ...visibleReminderWhere(actor), ...(actor.teamOnly && { visibility: "org" }), id }, with: related }).then((row) => row ?? null);
  if (!row) throw new Error("Scheduled task was not found in this workspace.");
  return row;
}

function requirePostMove(actor: ReminderActor, row: Task, platform: string, requested: string, visibility?: string) {
  if (row.chat?.platform !== platform || row.visibility !== "org" || visibility === "personal") {
    throw new Error(`Only an existing ${platform === "teams" ? "Microsoft Teams" : "Slack"} team task can move to a channel.`);
  }
  if (row.createdByUserId !== actor.userId) throw new Error("Only the creator can move this task.");
  // External actors are already scoped to this installation's unowned tasks in the source channel.
  if (!actor.userId && (requested !== "current" || !canManageReminder(actor, row))) {
    throw new Error("This task can only move to the top level of its current channel.");
  }
}

function taskDestination(task: Task, locale: Locale, room?: ReminderRoom, creator?: string | null) {
  const chat = task.chat;
  const channel = isDeliveryChannel(chat?.platform) ? chat.platform : "whatsapp";
  if (!room && chat?.chatType === "group") {
    const teams = channel === "teams" ? readTeamsDestination(chat.channelId)?.fields : undefined;
    room = { thread: channel === "slack" ? chat.channelId.includes(":") : !!teams?.teamsReplyToId, group: teams?.teamsConversationType === "groupChat" };
  }
  return reminderDestination(channel, locale, room, creator);
}

/** A task as the model reads it. */
export function view(task: Task, destination = taskDestination(task, "en")) {
  const schedule = scheduleFromColumns(task);
  const nextRunAt = task.nextRunAt;
  return {
    id: task.id, title: task.title, instruction: task.instruction, status: task.status,
    visibility: task.visibility, contextMode: effectiveContextMode(task), timeZone: task.timeZone, creator: task.createdBy?.name ?? null,
    aisaBudgetUsd: task.aisaBudgetMicros === null ? null : task.aisaBudgetMicros / 1_000_000,
    schedule: schedule ? scheduleToInput(schedule) : null,
    nextRunAt: nextRunAt ? describeInstant(nextRunAt, task.timeZone) : null,
    destination,
  };
}

const RUN_NOW_FAILURES: Record<string, string> = {
  not_found: "Scheduled task was not found in this workspace.",
  forbidden: "Only the task's creator or a workspace admin can run it.",
  private_chat_task: "Only the task's creator can run a task that delivers to Slack, Microsoft Teams or a private chat in another app.",
  not_runnable: "Only an active task can run now. Resume it first.",
  channel_not_connected: "The chat this task delivers to is not connected.",
};

/** Only called from a verified chat. An existing task can deliver to a different room, even on another platform. */
async function internalResults(auth: MemberAuth, row: Task) {
  const current = reminderChatOf(auth.current);
  const { chat } = row;
  if (chat && current?.platform === chat.platform && current.channelId === chat.channelId) return "this chat";
  if (row.chatId === null || chat?.chatType === "p2p") return taskDestination(row, "en");
  if (chat) return internalTaskRoom(row.organizationId, row.createdByUserId, chat).catch(() => undefined);
}

async function runDestination(auth: ToolContext["session"]["auth"], row: Task) {
  if (auth.steeredBy?.length || hasExplicitPositiveBudget(row) || (await readTaskConsents(row.id)).length) return;
  return internalResults(auth, row);
}

/** The task as the requester would run it now. The pin covers everything that decides what runs, for whom and where. */
async function runNowPlan(auth: MemberAuth, id: string, resendRunId?: string) {
  const member = await settingsActor(auth);
  const row = await lookup({ ...member, teamOnly: (await chatAudience(auth)).audience !== "direct" }, id);
  // First, because an admin cannot run such a task either. An admin can send a saved result again.
  if (!resendRunId && isCreatorOnlyTask(member, row)) throw new Error(RUN_NOW_FAILURES.private_chat_task);
  if (!canManageReminder(member, row)) throw new Error(RUN_NOW_FAILURES.forbidden);
  if (resendRunId) {
    const { runs } = await loadReminderRuns([row], 0, [resendRunId]);
    const run = runs.get(id)?.find(item => item.id === resendRunId && item.canResend);
    if (!run || row.status === "cancelled") throw new Error("There is no saved result to send for this run. Do not run the task again.");
    return { member, row, run, pin: JSON.stringify([id, resendRunId, row.title, row.visibility, row.chatId, row.createdByUserId]) };
  }
  if (row.status !== "active") throw new Error(RUN_NOW_FAILURES.not_runnable);
  const { title, instruction, visibility, contextMode, chatId, createdByUserId, aisaBudgetMicros } = row;
  return { member, row, pin: JSON.stringify([id, title, instruction, visibility, contextMode, chatId, createdByUserId, aisaBudgetMicros]) };
}

export const runScheduledTask = defineTool({
  description: "Run one existing active task now, only when explicitly asked, by an id from list_scheduled_tasks. The server may ask the requester to confirm. The result arrives in the task's own chat, and its schedule does not change. Asking twice within a minute returns the same run. To send a saved result again, always supply resendRunId. Never substitute a new run for a resend.",
  inputSchema: runNowInput,
  availableInSubagents: false,
  approval: reviewedApproval("task-run-target", async (toolInput, { session }) => {
    const { id, language, resendRunId } = parseToolInput(runNowInput, toolInput);
    const { member, row, pin, run } = await runNowPlan(session.auth, id, resendRunId);
    const locale = language ?? await memberLocale(member.userId);
    const labels = SETTINGS_LABELS[locale];
    const room = await reminderRoom(member.organizationId, row.chat, reminderChatOf(session.auth.current) ?? undefined);
    const channel = taskDestination(row, locale, room, member.userId === row.createdByUserId ? null : row.createdBy?.name);
    const reaches = await runDestination(session.auth, row);
    const prompt = settingsPrompt(run ? "resendTask" : "runTask", [
      { label: labels.task, to: run ? `${row.title} · #${run.number} · ${describeInstant(new Date(run.runAt), row.timeZone)}` : row.title }, { label: labels.destination, to: channel },
      ...(row.createdBy ? [{ label: labels.creator, to: row.createdBy.name }] : []),
    ], locale, session.auth.current!.authenticator);
    return { actor: member, pin, prompt, ...(reaches && { check: {
      action: "run_scheduled_task", locale,
      reaches: `nobody new: the task's own existing internal chat (${reaches})`,
      description: run ? "Sends one saved result again to the task's internal chat without running the task again."
        : "Runs an existing task once now and sends the result to its internal chat. Its schedule stays the same.",
      input: { task: row.title, ...(run && { resendSavedResult: run.number }) },
    } }) };
  }),
  async execute(input, ctx) {
    const { id, resendRunId } = parseToolInput(runNowInput, input);
    const requireSamePlan = await claimReview("task-run-target", await settingsActor(ctx.session.auth), ctx);
    const { member, row, pin } = await runNowPlan(ctx.session.auth, id, resendRunId);
    requireSamePlan(pin);
    if (!ctx.approval && !await runDestination(ctx.session.auth, row)) throw new Error("Request fresh approval for this task.");
    if (resendRunId) {
      const result = await resendResult(member, id, resendRunId, row.chatId);
      if (!result.ok) throw new Error("Could not resend this result. Check the run and its destination. Do not run the task again.");
      return { ...result, title: row.title, destination: view(row).destination, resent: result.status === "delivered" };
    }
    const run = await runReminderNowForOrg(member, id);
    if (!run.ok) throw new Error(RUN_NOW_FAILURES[run.error] ?? `The task could not run (${run.error}).`);
    return { ok: true, title: row.title, destination: view(row).destination, status: run.status, alreadyRequested: run.reused };
  },
});

/** `allTeam` lists the team tasks every member sees on the Automations page, including their instructions and approved actions in verified internal chats. */
export function listOptions(offerTeam: boolean) {
  return z.object({
    ...(offerTeam && { savedResults: z.boolean().optional().describe("List only tasks with refused results and their run IDs for Send again."), allTeam: z.boolean().optional().describe("True for every team task, also from other chats.") }),
  }).strict();
}

export function listScheduledTasksTool(offerTeam: boolean, unified = false, id?: string) {
  const schema = listOptions(offerTeam);
  return defineTool({
    description: "List tasks from this conversation and your own tasks. Use the returned ids to manage tasks. actions: what a task's runs may do without asking, in the shape update_scheduled_task takes.",
    inputSchema: schema,
    async execute(input, ctx) {
      const { allTeam, savedResults } = parseToolInput(schema, input) as { allTeam?: boolean; savedResults?: boolean };
      const verified = await verifiedChat(ctx.session.auth);
      if ((allTeam || savedResults) && !verified) throw new Error("Tasks from other chats are only listed in a verified internal chat.");
      const actor = await reminderActor(ctx.session.auth);
      const where = {
        AND: [
          visibleReminderWhere(actor),
          ...(actor.userId && !allTeam ? [{ OR: [{ chatId: actor.chatId }, { createdByUserId: actor.userId }] }] : []),
        ],
        ...((actor.teamOnly || allTeam) && { visibility: "org" }),
        ...(id && { id }),
        status: { in: savedResults || parseWebThreadId(ctx.session.auth.current?.attributes.webThreadId)?.taskId ? ["active", "paused", "completed"] : ["active", "paused"] },
      };
      if (savedResults) {
        const runs = await db.query.reminderOccurrence.findMany({
          where: { status: "executed", reminder: { ...where, ...(actor.role !== "admin" && { createdByUserId: actor.userId! }) },
            message: { turnRows: { role: "assistant", status: "failed", RAW: m => sql`${m.parts} @> '[{"type":"data-refused-result"}]'::jsonb` } } },
          columns: { id: true, executedAt: true }, orderBy: { executedAt: "desc" }, limit: 30,
          with: { reminder: { columns: { id: true, title: true, timeZone: true, visibility: true } }, message: { columns: { parts: true } } },
        });
        return { savedResults: runs.filter(run => canResendTo(run.reminder.visibility, readParts(run.message?.parts))).map(({ id, executedAt, reminder }) => ({
          id: reminder.id, title: reminder.title, resendRunId: id, runAt: executedAt && describeInstant(executedAt, reminder.timeZone),
        })) };
      }
      const rows = await db.query.reminder.findMany({ where, with: related, orderBy: { nextRunAt: "asc", createdAt: "desc" }, limit: 30 });
      // What runs may do names people and accounts, so keep it out of external or unverified rooms.
      const approved = !verified ? new Map<string, unknown[]>() : await approvedActionsOf(rows.map(row => row.id));
      const history = unified && verified ? await loadReminderRuns(rows, 1, [], verified.userId) : null;
      const tasks = rows.map(row => {
        const task = { ...view(row), ...(approved.get(row.id)?.length && { actions: approved.get(row.id) }) };
        if (!unified) return task;
        const reminder = mapApiReminderToDemo({ ...row, nextRunAt: null, schedule: task.schedule,
          mine: row.createdByUserId === actor.userId, canManage: canManageReminder(actor, row), runs: history?.runs.get(row.id) });
        const { inProgress, waiting } = resolveTaskPauseState({ kind: "reminder", reminder });
        return { ...task, key: (row.kind === "once" ? "once:" : "schedule:") + row.id,
          section: inProgress ? "active" : "completed", waiting };
      });
      const now = { now: localNow(new Date(), actor.timeZone), timeZone: actor.timeZone };
      if (!allTeam) return { tasks, ...now };
      const total = await db.$count(tables.reminder, whereSql("reminder", where));
      return {
        tasks, ...now, total,
        ...(total > tasks.length && { more: "Only the first tasks are listed. The Automations page shows all of them." }),
      };
    },
  });
}

/** Only switch channels where people can follow up on a separately delivered result. */
export function personalReminderDefault(platform: DeliveryChannel) {
  return platform === "web" || platform === "telegram" || platform === "whatsapp" || platform === "slack"
    ? "task" as const : "conversation" as const;
}

function createInput(
  input: NewTaskInput,
  timeZone: string,
  now: Date,
  minInterval: number,
  defaultVisibility: "org" | "personal",
  personalDefault: "task" | "conversation",
) {
  const title = textField(input.title, TITLE_MAX);
  const instruction = textField(input.instruction, INSTRUCTION_MAX);
  if (!title) throw new Error(`Provide a title up to ${TITLE_MAX} characters (this one has ${Array.from(input.title.trim()).length}).`);
  if (!instruction) throw new Error(`Provide an instruction up to ${INSTRUCTION_MAX} characters (this one has ${Array.from(input.instruction.trim()).length}).`);
  if (postTarget(input) && input.visibility === "personal") throw new Error(PERSONAL_TASK_DIRECT_CHAT_ERROR);
  const visibility = postTarget(input) ? "org" : input.visibility ?? defaultVisibility;
  const mode = contextModeFor(input.contextMode, visibility);
  if (!mode.ok) throw new Error("A team task always runs separately each time. Use contextMode task or omit it.");
  const aisaBudgetMicros = usdToBudgetMicros(input.aisaBudgetUsd) ?? null;
  const parsed = parseScheduleInput(input, timeZone, now, { minIntervalMinutes: minInterval });
  if (!parsed.ok) {
    if (parsed.error === "interval_too_short") throw new Error(`Invalid schedule (interval_too_short): ${intervalFloorError(minInterval)}`);
    throw new Error(`Invalid schedule (${parsed.error}). It's ${localNow(now, timeZone)} in ${timeZone}.`);
  }
  if (input.gmailReply && (visibility !== "personal" || parsed.schedule.kind !== "once" || input.actions?.length || aisaBudgetMicros !== null)) {
    throw new Error("Use gmailReply only for a personal one-off reminder without approved actions or a data budget.");
  }
  return {
    title, instruction, timeZone, schedule: parsed.schedule, nextRunAt: parsed.nextRunAt, visibility,
    contextMode: visibility === "org" ? "task" as const : (mode.mode ?? personalDefault),
    aisaBudgetMicros,
  };
}

/** How far ahead a once task may run without a check, and how long a scheduled run may keep moving its own task. */
const FOLLOW_UP_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Maximum times a one-off personal follow-up may reschedule itself during its own scheduled runs. */
const MAX_SELF_RESCHEDULES = 3;
/** Active one-off tasks a member may have before another one needs approval. */
const FOLLOW_UP_LIMIT = 5;
export const FOLLOW_UP_LIMIT_MESSAGE = "Not saved: the limit of 5 active once tasks without approval was reached. Call schedule_task again and the user will be asked to approve it.";

const ROOM_ACCESS_REQUIRED = "This task is unchanged. Only its creator, or an admin who can open its Slack or Teams channel or group, can change its instruction. If this person is in it, Slack or Teams may not have answered: try again shortly.";
const updateDescription = (posts?: Posts) => `Update a task by an id from list_scheduled_tasks. Set status to paused or active to pause or resume. Send the full new schedule when changing timing. ${posts === "slack" ? "To move a Slack team task to a new top-level channel post, set slackChannel. Never move to a DM or another platform. To send its results to a DM instead, create the task in that DM and cancel this one." : posts === "teams" ? "To move a Teams team task to a new post in a channel or group chat, set teamsRoom. Never move to a private chat or another platform." : "It cannot change the delivery channel."} contextMode switches a personal task between conversation and task; a team task stays task, and making a task a team task switches it to task. Switching a team task to personal requires supplying the full instruction so the user can review and approve it. aisaBudgetUsd sets the per-run AIsa data spend cap in USD (any non-negative amount), or null to return to the default automatic limit (up to ${formatAisaUsd(aisaTurnLimitMicros())}/run); raising or enabling a budget or changing visibility requires approval. The server checks other edits, moves and resumes. Do not promise a card. On private-chat tasks, only the creator can edit instruction; non-creator admins can edit title, schedule, contextMode, aisaBudgetUsd, pause and resume only. On a team task in a Slack or Teams channel or group, admins who can open it can edit instruction too.`;
const updateScheduledSentence = `In a scheduled run of a personal once task without an explicit positive AIsa budget, it can only move that task to a later time, up to ${MAX_SELF_RESCHEDULES} times within 7 days after the task was created, without asking.`;
export const updateScheduledTaskTool = (minInterval = MIN_INTERVAL_MINUTES, posts?: Posts) => ({
  description: `${updateDescription(posts)} ${updateScheduledSentence}`, inputSchema: updateTaskSchema(minInterval, posts),
});
const cancelDescription = "Permanently cancel a task by an id from list_scheduled_tasks after the user's approval. Use update_scheduled_task to pause it temporarily.";
const cancelScheduledSentence = "In a scheduled run of a personal task, it can cancel only that task, without asking.";

function postReach(post: PostDestination) {
  const name = post.place ? teamsPlaceLabel(post.place, "en", true) : post.label;
  const room = post.place?.scope === "groupChat" ? "group chat" : "channel";
  const platform = post.place ? "Teams" : "Slack";
  return post.requested === "current" ? `this internal ${platform} ${room} (${name})` : `internal ${platform} ${room} ${name}`;
}

/** Keep ordinary same-chat reminders fast. Only longer waits and internal channel posts need a decision. */
async function scheduleReview(auth: ToolContext["session"]["auth"], input: NewTaskInput, task: ReturnType<typeof createInput>,
  now: Date, room: Awaited<ReturnType<typeof chatAudience>>, post?: PostDestination): Promise<OwnCall | "not-applicable" | "user-approval"> {
  if (listsActions(input) || task.aisaBudgetMicros !== null || auth.steeredBy?.length || post?.external) return "user-approval";
  const chat = await verifiedChat(auth, async () => room);
  if (!chat || task.visibility !== (post || chat.sharedRoom ? "org" : "personal")) return "user-approval";
  const once = task.schedule.kind === "once";
  if (!post && (!once || task.nextRunAt.getTime() - now.getTime() <= FOLLOW_UP_WINDOW_MS)) return "not-applicable";
  const reaches = post ? postReach(post) : parseWebThreadId(auth.current?.attributes.webThreadId)?.conversation ? "the person's main web chat" : "this chat";
  return {
    action: "schedule_task", reaches,
    description: `Schedules a ${once ? "one-off" : "recurring"} task that reports to ${post ? "an internal " + (post.place ? "Teams conversation" : "Slack channel") : "the chat"}. It adds no paid data budget or pre-approved actions and can be paused or cancelled.`,
    input: { title: task.title, schedule: formatScheduleSummary(task.schedule, "en"),
      when: task.schedule.kind === "interval" && !input.at ? "starting in " + task.schedule.everyMinutes + " minutes" : describeInstant(task.nextRunAt, task.timeZone),
      currentTime: describeInstant(now, task.timeZone), instruction: task.instruction, destination: reaches },
  };
}

async function updateCheck({ auth, turn }: ToolContext["session"], row: Task, patch: TaskPatch, now: Date, post?: PostDestination, startAt?: string): Promise<OwnCall | undefined> {
  const effectiveBudget = patch.aisaBudgetMicros === undefined ? row.aisaBudgetMicros : patch.aisaBudgetMicros;
  if (auth.steeredBy?.length || post?.external || (effectiveBudget !== null && effectiveBudget > 0)) return;
  const destination = post ? postReach(post) : await internalResults(auth, row);
  if (!destination) return;
  const resumed = row.status === "paused" ? patch.status === "active" : row.status === "completed" && !!patch.schedule && patch.status !== "paused";
  const onlyResume = resumed && !post && !patch.schedule && !patch.instruction && !patch.title && !patch.contextMode && patch.aisaBudgetMicros === undefined;
  const currentSchedule = scheduleFromColumns(row);
  const nextSchedule = patch.schedule
    ? patch.schedule.kind === "interval"
      ? `${formatScheduleSummary(patch.schedule, "en")}, ${startAt ? `starting ${patch.schedule.start}` : `starting in ${patch.schedule.everyMinutes} minutes`} (${row.timeZone})`
      : `${formatScheduleSummary(patch.schedule, "en")} (${row.timeZone})`
    : undefined;
  const question = turn?.metadata?.webReminderQuestion;
  const answering = resumed && !post && row.visibility === "personal" && row.kind === "once" && patch.schedule?.kind === "once" &&
    auth.current?.authenticator === "waka-web" && parseWebThreadId(auth.current.attributes.webThreadId)?.taskId === row.id &&
    turn?.metadata?.webReminderTask === row.id && typeof question === "string" && Object.values(reminderQuestion).includes(question);
  return {
    ...(answering && {
      reminderQuestion: `[The person chose to set the finished reminder ${JSON.stringify(Array.from(row.title).slice(0, 120).join(""))} again, and Setall asked:] ${question}`,
    }),
    action: onlyResume ? "resume_scheduled_task" : "update_scheduled_task",
    description: onlyResume ? "Turns a scheduled task back on. It can be paused again."
      : "Updates a scheduled task or where it reports inside the team. It adds no paid data budget or pre-approved actions and can be changed back.",
    reaches: post ? destination : `nobody new: results still go to the task's existing internal chat (${destination})`,
    input: {
      task: row.title,
      ...(patch.instruction !== undefined && { currentInstruction: row.instruction, newInstruction: patch.instruction }),
      ...(nextSchedule && {
        ...(currentSchedule && { currentSchedule: formatScheduleSummary(currentSchedule, "en") }),
        newSchedule: nextSchedule,
        currentTime: describeInstant(now, row.timeZone),
      }),
      ...(post && { newDestination: destination }),
      ...(resumed && { resumed }),
      ...(patch.title && { newTitle: patch.title }),
    },
  };
}

/**
 * The member's active one-off tasks in this team. Tasks saved with approval count too: nothing records how a task was
 * created yet.
 */
function activeOnceTasks(executor: Database, organizationId: string, userId: string) {
  return executor.$count(tables.reminder, and(
    eq(tables.reminder.organizationId, organizationId),
    eq(tables.reminder.createdByUserId, userId),
    eq(tables.reminder.executionMode, "turn"),
    isNull(tables.reminder.capMicros),
    eq(tables.reminder.kind, "once"),
    eq(tables.reminder.status, "active"),
  ));
}

/**
 * The task a scheduled run may manage: the run's own personal task created by the run's member. Team tasks, memory
 * tasks and runs of another member's task get no task tools. A task cancelled during the run keeps its tools listed, so
 * the prompt cache survives, and they refuse to run.
 */
async function scheduledRunTask(auth: MemberAuth) {
  const scope = memberScope(auth);
  const attrs = auth.current?.attributes;
  if (!scope?.userId || attrs?.goalId || attrs?.scheduledVisibility !== "personal") return null;
  if ((await chatAudience(auth)).audience !== "direct") return null;
  const { scheduledOccurrenceId: occurrenceId, scheduledReminderId: reminderId } = attrs;
  if (typeof occurrenceId !== "string" || typeof reminderId !== "string") return null;
  const occurrence = await db.query.reminderOccurrence.findFirst({
    where: { id: occurrenceId, reminderId, status: "executed" },
    columns: {},
    with: { reminder: true },
  }).then((row) => row ?? null);
  const task = occurrence?.reminder;
  if (!task || task.organizationId !== scope.orgId || task.createdByUserId !== scope.userId || task.visibility !== "personal" ||
      task.executionMode !== "turn") return null;
  return { task, actor: { organizationId: scope.orgId, userId: scope.userId } };
}

function executedOccurrences(executor: Database, reminderId: string) {
  return executor.$count(tables.reminderOccurrence, and(
    eq(tables.reminderOccurrence.reminderId, reminderId),
    eq(tables.reminderOccurrence.status, "executed"),
  ));
}

function hasExplicitPositiveBudget(row: { aisaBudgetMicros: number | null }): boolean {
  return row.aisaBudgetMicros !== null && row.aisaBudgetMicros > 0;
}

/**
 * update and cancel for the current task of a scheduled run, without approval. A run cannot create tasks. Every run gets
 * the same two texts: anything about its own task here would keep runs from sharing the cached prompt.
 */
export async function scheduledRunTools(ctx: DynamicContext): Promise<DynamicToolSet | null> {
  const current = await scheduledRunTask(ctx.session.auth);
  if (!current) return null;
  const { task } = current;
  const notThisTask = "In a scheduled run you can only change the task that is running now.";
  async function verified(auth: MemberAuth, id: string) {
    await requireMember(auth);
    if (id !== task.id) throw new Error(notThisTask);
    const now = await scheduledRunTask(auth);
    if (!now || now.task.id !== task.id || now.task.status === "cancelled") throw new Error("This task can no longer be changed from this run.");
    return now;
  }
  return {
    cancel_scheduled_task: defineTool({
      description: `${cancelDescription} ${cancelScheduledSentence}`,
      inputSchema: taskId,
      async execute(input, ctx) {
        const { id } = parseToolInput(taskId, input);
        const { task: row, actor } = await verified(ctx.session.auth, id);
        const attrs = ctx.session.auth.current?.attributes;
        const version = attrs?.gmailReplyVersion;
        if (version && gmailReplyRead.get() !== attrs.scheduledOccurrenceId) throw new Error("Read the original Gmail reply before cancelling.");
        if (!await cancelTrackedReminder(actor, "agent", reminderChatOf(ctx.session.auth.current)?.platform, row.id, row.visibility,
          typeof version === "string" ? { version, sourceId: String(attrs?.gmailReplySource) } : undefined)) throw new Error("This task can no longer be changed from this run.");
        return { ok: true, title: row.title };
      },
    }),
    update_scheduled_task: defineTool({
      description: `${updateDescription()} ${updateScheduledSentence} In a scheduled run send only its id and a once schedule.`,
      inputSchema: reschedule,
      async execute(input, ctx) {
        if (ctx.session.auth.current?.attributes.gmailReplyVersion) throw new Error("An early reply check cannot move the deadline.");
        const { id, schedule } = parseToolInput(reschedule, input);
        const { actor } = await verified(ctx.session.auth, id);
        if (schedule.kind !== "once") throw new Error("A scheduled run can only move this task to a later one-off time.");
        const now = new Date();
        const parsed = parseScheduleInput(schedule, task.timeZone, now);
        if (!parsed.ok) throw new Error(`Invalid schedule (${parsed.error}). It's ${localNow(now, task.timeZone)} in ${task.timeZone}.`);
        const updated = await editTrackedReminder(actor, "agent", reminderChatOf(ctx.session.auth.current)?.platform, id, { schedule: parsed.schedule }, now, async (existing, tx) => {
          if (existing.organizationId !== actor.organizationId || existing.createdByUserId !== actor.userId ||
              existing.visibility !== "personal" || existing.executionMode !== "turn") {
            throw new Error("This task can no longer be changed from this run.");
          }
          if (hasExplicitPositiveBudget(existing)) {
            throw new Error("A scheduled run cannot reschedule a task with an explicit AIsa data budget.");
          }
          const at = onceInstant(existing);
          if (existing.kind !== "once" || !at) throw new Error("A scheduled run can only move a one-off task.");
          if (await executedOccurrences(tx, existing.id) > MAX_SELF_RESCHEDULES) {
            throw new Error(`A follow-up can reschedule itself at most ${MAX_SELF_RESCHEDULES} times.`);
          }
          const limit = existing.createdAt.getTime() + FOLLOW_UP_WINDOW_MS;
          if (parsed.nextRunAt.getTime() <= at.getTime()) throw new Error("The new time must be later than the task's current time.");
          if (parsed.nextRunAt.getTime() > limit) {
            throw new Error(`A follow-up can move to at most 7 days after it was created (${describeInstant(new Date(limit), existing.timeZone)}).`);
          }
        });
        if (!updated) throw new Error("This task was cancelled and cannot be moved.");
        return { ok: true, task: view(await lookup({ ...actor, role: "member" }, id)) };
      },
    }),
  };
}

function sameReminderSchedule(a: Schedule | null, b: Schedule): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "once" && b.kind === "once") return a.at === b.at;
  if (a.kind === "weekly" && b.kind === "weekly") {
    const aw = [...a.weekdays].sort((x, y) => x - y);
    const bw = [...b.weekdays].sort((x, y) => x - y);
    return a.minuteOfDay === b.minuteOfDay && aw.length === bw.length && aw.every((v, i) => v === bw[i]);
  }
  if (a.kind === "monthly" && b.kind === "monthly") {
    return a.dayOfMonth === b.dayOfMonth && a.minuteOfDay === b.minuteOfDay;
  }
  if (a.kind === "interval" && b.kind === "interval") {
    return a.everyMinutes === b.everyMinutes;
  }
  return false;
}

export function formatButtonConfirmedSummary(
  schedule: Schedule,
  timeZone: string,
  locale: Locale,
  nextRunAt: Date | null,
  rawAt?: string,
  otherDestinationLabel?: string | null,
): string {
  const actualSpec: NextStepScheduleSpec | null = schedule.kind === "weekly"
    ? { kind: "weekly", weekdays: schedule.weekdays, minuteOfDay: schedule.minuteOfDay, timeZone, explicitTime: true, showTimeZone: true }
    : schedule.kind === "monthly"
      ? { kind: "monthly", dayOfMonth: schedule.dayOfMonth, minuteOfDay: schedule.minuteOfDay, timeZone, explicitTime: true, showTimeZone: true }
      : schedule.kind === "interval"
        ? { kind: "interval", everyMinutes: schedule.everyMinutes, timeZone, explicitTime: true, showTimeZone: true }
        : null;
  if (otherDestinationLabel) {
    const cadence = actualSpec
      ? formatScheduleCadence(actualSpec, locale, true)
      : formatScheduleTiming(schedule, nextRunAt, timeZone, locale, rawAt);
    return `${cadence} · ${otherDestinationLabel}`;
  }
  return actualSpec
    ? formatScheduleConfirmedSummary(actualSpec, locale)
    : formatScheduleTiming(schedule, nextRunAt, timeZone, locale, rawAt);
}

export async function reminderTools(ctx: DynamicContext) {
  const scope = memberScope(ctx.session.auth);
  const attrs = ctx.session.auth.current?.attributes;
  const destination = reminderChatOf(ctx.session.auth.current);
  if (!scope || (!scope.userId && !isExternalSlackSender(ctx.session.auth)) || attrs?.scheduledOccurrenceId || !destination) return null;
  // Email can identify a chargeable chat, but the scheduler cannot deliver to it.
  const platform = destination.platform;
  if (!isDeliveryChannel(platform)) return null;
  const room = await turnChatAudience(ctx);
  const { audience, teamAllowed } = room;
  if (!teamAllowed) return null;
  const defaultVisibility: "org" | "personal" = audience === "direct" ? "personal" : "org";
  const channel = reminderChannelNames[destination.platform];
  const personalDefault = personalReminderDefault(platform);
  // Eve can rebuild the tools when an approval resumes. Keep the clock used to show this turn's slots.
  const reviewedAt = new Date(await ctx.memo(["reminder-clock", ctx.turn?.id ?? null], () => ctx.now.getTime()));
  let currentRoom: ReminderRoom | undefined;
  const { timeZone, locale } = await memberPreferences(ctx, scope);
  // Eve fails the turn when one evaluation reads the same memo twice, so reuse the audience from above.
  const canRunNow = await verifiedChat(ctx.session.auth, async () => room);
  const turnQuote = ctx.turn && ctx.view ? latestTurnAisaQuote(calls(ctx.view, { turnId: ctx.turn.id })) : null;
  const minInterval = minIntervalMinutesForEnv();
  const minIntervalDesc = minInterval > MIN_INTERVAL_MINUTES
    ? `at least ${minInterval} on this Vercel Hobby deployment's 15-minute scheduler cadence`
    : `at least ${minInterval}`;
  const slack = destination.platform === "slack";
  const teams = destination.platform === "teams";
  const discussion = parseWebThreadId(attrs?.webThreadId)?.taskId;
  const goalChat = !!parseWebThreadId(attrs?.webThreadId)?.conversation;
  const posts: Posts = slack ? "slack" : teams ? "teams" : undefined;
  // Eve's prompt hook is synchronous. The request hook checks the actions first.
  const reasons = new Map<string, ReviewReason>();
  async function decide(context: DecisionContext, check?: OwnCall) {
    if (!check) return "user-approval" as const;
    const result = await checkOwnTool(context, check);
    if (result === "approved") return result;
    if (result.reason) reasons.set(context.callId, result.reason);
    return "user-approval" as const;
  }
  const reviewedActions = new Map<string, ReviewedTaskAction[]>();
  const actionLines = (callId: string, input: unknown, promptLocale: Locale) => {
    const reviewed = reviewedActions.get(callId);
    if (!reviewed && listsActions(input)) throw new Error("Review unavailable. Request a fresh review.");
    return consentSection((reviewed ?? []).map(item => ({ ...item, ...item.consent })), promptLocale, ctx.session.auth.current!.authenticator);
  };
  const buttonSchedule = await (async (): Promise<{ orgId: string; memberId: string; token: string; record: StoredNextStepActionSet; action: NextStepScheduleAction } | null> => {
    const token = attrs?.[NEXT_STEP_ACTION_TOKEN_ATTR];
    const orgId = attrs?.[NEXT_STEP_ACTION_ORG_ATTR];
    const memberId = attrs?.[NEXT_STEP_ACTION_MEMBER_ATTR];
    if (typeof token !== "string" || typeof orgId !== "string" || typeof memberId !== "string") return null;
    const saved = await readNextStepActionSet(orgId, memberId, token).catch(() => null);
    const chosen = saved && typeof saved.chosenIndex === "number" ? saved.actions[saved.chosenIndex] : undefined;
    return saved && chosen?.kind === "schedule" ? { orgId, memberId, token, record: saved, action: chosen } : null;
  })();
  const scheduleTimeZone = buttonSchedule?.action.schedule.timeZone ?? timeZone;
  // If the member typed a follow-up message in the same turn (e.g., "change to 10:00" while a confirmation card was open),
  // lift the schedule lock so their explicit edit can be saved, while still requiring paid-data spend confirmation.
  const userSteeredTurn = Boolean(
    buttonSchedule && ctx.view && ctx.turn &&
    deliveries(ctx.view, { turnId: ctx.turn.id }).filter(
      d => d.principal?.type === "user" && !d.reply && (d.parts?.length ?? 0) > 0,
    ).length > 1,
  );
  const verifyButtonSchedule = (task: ReturnType<typeof createInput>, requested: string | undefined) => {
    if (!buttonSchedule) return;
    if (buttonSchedule.action.requiresSpendConfirm && task.aisaBudgetMicros === null) {
      throw new Error("This task uses paid AIsa data. Pass aisaBudgetUsd so the member can review and approve the per-run spend cap.");
    }
    if (userSteeredTurn) return;
    if (requested !== undefined) {
      throw new Error("This schedule button delivers to the current conversation. Do not set slackChannel or teamsRoom.");
    }
    const spec = buttonSchedule.action.schedule;
    let matches = false;
    if (spec.kind === "weekly" && task.schedule.kind === "weekly") {
      const a = [...spec.weekdays].sort((x, y) => x - y);
      const b = [...task.schedule.weekdays].sort((x, y) => x - y);
      matches = task.schedule.minuteOfDay === spec.minuteOfDay && a.length === b.length && a.every((v, i) => v === b[i]);
    } else if (spec.kind === "monthly" && task.schedule.kind === "monthly") {
      matches = task.schedule.dayOfMonth === spec.dayOfMonth && task.schedule.minuteOfDay === spec.minuteOfDay;
    } else if (spec.kind === "interval" && task.schedule.kind === "interval") {
      matches = task.schedule.everyMinutes === spec.everyMinutes;
    }
    if (!matches) {
      const expected = spec.kind === "weekly"
        ? `kind="weekly", weekdays=${JSON.stringify(spec.weekdays)}, time="${formatMinuteOfDay(spec.minuteOfDay)}"`
        : spec.kind === "monthly"
          ? `kind="monthly", dayOfMonth=${spec.dayOfMonth}, time="${formatMinuteOfDay(spec.minuteOfDay)}"`
          : `kind="interval", everyMinutes=${spec.everyMinutes}`;
      throw new Error(`The schedule must match the button clicked by the member (${expected}, timeZone="${spec.timeZone}").`);
    }
  };
  const newTask = newTaskSchema(minInterval, posts);
  const createPrompt = (input: NewTaskInput, callId: string) => {
    const target = postTarget(input) ? postDestinations.get().calls[callId] : undefined;
    if (postTarget(input) && !target) throw new Error("Destination unavailable.");
    const task = createInput(input, scheduleTimeZone, reviewedAt, minInterval, target ? "org" : defaultVisibility, personalDefault);
    const promptLocale = inferApprovalLocale(`${task.title}\n${task.instruction}`, locale);
    const timingLine = formatScheduleTiming(task.schedule, task.nextRunAt, scheduleTimeZone, promptLocale, input.at);
    return withReason([
      scheduleQuestion[promptLocale](task.title),
      timingLine,
      destinationPrefix[promptLocale] + (target ? postLabel(target, promptLocale) : goalChat ? reminderCopy[promptLocale].mainWeb : reminderDestination(platform, promptLocale, currentRoom)),
      task.instruction,
      ...(task.aisaBudgetMicros !== null && turnQuote ? [quotePromptLine[promptLocale](turnQuote)] : []),
      ...(task.aisaBudgetMicros !== null ? [budgetPromptLine[promptLocale](task.aisaBudgetMicros)] : []),
      ...actionLines(callId, input, promptLocale),
    ].join("\n"), reasons.get(callId), promptLocale);
  };
  const { description: updateText, inputSchema: updateTask } = updateScheduledTaskTool(minInterval, posts);
  const cancelTargets = new Map<string, { title: string; nextRun: string | null }>();
  const updateTargets = new Map<string, {
    title: string;
    budgetMicros: number | null;
    budgetChanged: boolean;
    visibility?: "org" | "personal";
    instruction?: string;
    destination?: Task;
    room?: ReminderRoom;
    schedule: Schedule | null;
    nextRunAt: Date | null;
    timeZone: string;
    resumed: boolean;
  }>();
  const updatePrompt = (input: z.infer<typeof updateTask>, callId: string) => {
    const post = postTarget(input) ? postDestinations.get().calls[callId] : undefined;
    if (postTarget(input) && post?.taskId !== input.id) throw new Error("Destination unavailable.");
    const target = (callId ? updateTargets.get(callId) : undefined) ?? updateTargets.get(input.id);
    const promptLocale = inferApprovalLocale(
      `${target?.title ?? input.title ?? ""}\n${target?.instruction ?? input.instruction ?? ""}`,
      locale,
    );
    const row = target?.destination;
    const destination = post ? [movedPrefix[promptLocale] + postLabel(post, promptLocale)]
      : row ? [destinationPrefix[promptLocale] + taskDestination(row, promptLocale, target.room, row.createdByUserId !== scope.userId ? row.createdBy?.name : null)] : [];
    if (!target) {
      const parsedSchedule = input.schedule
        ? parseScheduleInput(input.schedule, timeZone, reviewedAt, { minIntervalMinutes: minInterval })
        : null;
      const fallbackScheduleLine = parsedSchedule?.ok
        ? updateScheduleLine[promptLocale](formatScheduleTiming(parsedSchedule.schedule, parsedSchedule.nextRunAt, timeZone, promptLocale, input.schedule?.at))
        : input.schedule
          ? updateScheduleLine[promptLocale](input.schedule.kind)
          : null;
      return [
        updateQuestion[promptLocale](input.title ?? input.id),
        ...destination,
        ...(input.visibility ? [updateVisibilityLine[promptLocale](input.visibility)] : []),
        ...(input.aisaBudgetUsd === null ? [defaultBudgetPromptLine[promptLocale](aisaPrice(aisaTurnLimitMicros(), promptLocale))] : []),
        ...(typeof input.aisaBudgetUsd === "number" ? [budgetPromptLine[promptLocale](Math.round(input.aisaBudgetUsd * 1_000_000))] : []),
        ...(fallbackScheduleLine ? [fallbackScheduleLine] : []),
        ...(input.status === "active" ? [updateResumeLine[promptLocale]] : []),
        ...(input.instruction ? [input.instruction] : []),
        ...actionLines(callId, input, promptLocale),
      ].join("\n");
    }
    return withReason([
      updateQuestion[promptLocale](target.title),
      ...destination,
      ...(target.visibility ? [updateVisibilityLine[promptLocale](target.visibility)] : []),
      ...(target.budgetMicros !== null && turnQuote ? [quotePromptLine[promptLocale](turnQuote)] : []),
      ...(target.budgetMicros !== null
        ? [budgetPromptLine[promptLocale](target.budgetMicros)]
        : target.budgetChanged
          ? [defaultBudgetPromptLine[promptLocale](aisaPrice(aisaTurnLimitMicros(), promptLocale))]
          : []),
      ...(target.schedule ? [updateScheduleLine[promptLocale](formatScheduleTiming(target.schedule, target.nextRunAt, target.timeZone, promptLocale, input.schedule?.at))] : []),
      ...(row && !target.nextRunAt ? [`${noRun[promptLocale]} (${target.timeZone})`]
        : row && !target.schedule && target.nextRunAt ? [nextRunPrefix[promptLocale] + formatRun(target.nextRunAt, target.timeZone, promptLocale)] : []),
      ...(target.resumed ? [updateResumeLine[promptLocale]] : []),
      ...(target.instruction ? [target.instruction] : []),
      ...actionLines(callId, input, promptLocale),
    ].join("\n"), reasons.get(callId), promptLocale);
  };
  /** The actions its runs may take after this edit, and the plan a card for it pins. */
  async function updatedActions(session: ToolContext["session"], signal: AbortSignal, row: Task,
    patch: Parameters<typeof endsConsents>[1], moves: boolean, actions?: NewTaskInput["actions"]) {
    const held = await readTaskConsents(row.id);
    const editor = memberScope(session.auth)?.userId ?? null;
    const ends = endsConsents(row, moves ? { ...patch, chatId: null } : patch, held.map(consent => consent.approvedByUserId), editor);
    const visibility = (patch.visibility ?? row.visibility) === "org" ? "org" : "personal";
    if (actions?.length && visibility === "personal" && row.createdByUserId !== editor) {
      throw new Error("Only the creator can approve actions for a personal task, because its runs use their accounts.");
    }
    // A card in a room with outsiders cannot name the approvals a task has. They stay as they are, or end without a word on what they were.
    const shown = Boolean(actions?.length) || await verifiedChat(session.auth);
    const reviewed = shown ? await reviewActions(session, signal, visibility, actions, ends ? [] : held) : [];
    return { held, reviewed, shown, ended: !actions && (shown ? reviewed.length < held.length : ends && held.length > 0), pin: actionsPin([row.id, row.instruction, visibility, patch.instruction ?? null], reviewed) };
  }
  return {
    schedule_task: defineTool({
      description: `Create a ${channel} task when the time, frequency and precise instructions are clear. ${posts === "teams" ? 'Default to this exact thread or chat. Only for an explicit request to deliver each run as a new post in this or another Teams channel or group chat, set teamsRoom.' : slack ? 'Default to this exact thread or DM. Only for an explicit request to deliver each run as a new post in this or another joined channel, set slackChannel.' : goalChat ? 'This conversation belongs to one goal, so the task runs and reports in the person\'s main web chat. Say so, and put everything it needs from here into the instruction.' : 'Deliver to the current chat.'} The server decides whether saving shows an approval card. Do not promise one. Explicit requests for later one-offs and internal channel posts may run directly. Actions, custom budgets, non-default visibility, outside audiences, a colleague joining the turn and a sixth active one-off require approval. If the result says the limit was reached, call it again and the user will be asked. All times use the user's timezone. once needs at (YYYY-MM-DD HH:MM); weekly needs time (HH:MM) and ISO weekdays (1 Monday to 7 Sunday); monthly needs time and dayOfMonth (short months use their last day); interval needs everyMinutes (${minIntervalDesc}), optionally at for its first run. Weekly and monthly start at the next matching time. In shared Slack or Teams rooms visibility defaults to org (personal tasks require a direct chat). In direct chats visibility defaults to personal. Omit contextMode for the default: ${personalDefault} for personal tasks, task for team tasks. Task mode starts fresh with task memory and recent results. Only a personal task can use conversation mode to continue ${goalChat ? "the main web chat" : "this chat"}${personalDefault === "task" ? " when explicitly requested." : ". Use task for independent recurring work."} aisaBudgetUsd: optional per-run AIsa data spend cap in USD (any non-negative amount); pass this whenever the scheduled task will run paid AIsa data lookups (after telling the user the expected per-run cost and suggested cap), so the user approves it once here.`,
      inputSchema: newTask,
      approval: {
        // The server decides whether a call needs approval; the model cannot ask to skip it.
        async request({ toolInput, session, callId, abortSignal }) {
          let task, parsedInput, liveRoom, post;
          try {
            liveRoom = await chatAudience(session.auth);
            const { audience: liveAudience, policy } = liveRoom;
            if (!liveRoom.teamAllowed) return { type: "denied", reason: teamRefusal(liveRoom) };
            parsedInput = parseToolInput(newTask, toolInput);
            const requested = postTarget(parsedInput);
            if ((liveAudience !== "direct" || requested !== undefined) && parsedInput.visibility === "personal") {
              return { type: "denied", reason: PERSONAL_TASK_DIRECT_CHAT_ERROR };
            }
            if (isExternalSlackSender(session.auth) && policy?.newPostsMode !== "auto") {
              return { type: "denied", reason: PREVIEW_REQUIRES_MEMBER };
            }
            task = createInput(parsedInput, scheduleTimeZone, reviewedAt, minInterval, liveAudience === "direct" && requested === undefined ? "personal" : "org", personalDefault);
            verifyButtonSchedule(task, requested);
            const reviewed = await reviewActions(session, abortSignal, task.visibility, parsedInput.actions);
            if (requested !== undefined) post = await pinDestination(session.auth, requested, session.turn.id, callId);
            else currentRoom = await reminderRoom(scope.orgId, destination, destination, liveRoom);
            if (listsActions(parsedInput)) {
              reviewedActions.set(callId, reviewed);
              requireWholeCard(createPrompt(parsedInput, callId), session.auth.current!.authenticator);
              await pinReview("task-actions-target", await settingsActor(session.auth), session, callId, actionsPin([task.visibility], reviewed));
              return "user-approval";
            }
          } catch (error) {
            return { type: "denied", reason: (error as Error).message };
          }
          const caller = memberScope(session.auth);
          if (!caller?.userId) return "user-approval";
          const review = await scheduleReview(session.auth, parsedInput, task, reviewedAt, liveRoom, post);
          if (review === "user-approval") return review;
          if (task.schedule.kind === "once" && await activeOnceTasks(db, caller.orgId, caller.userId) >= FOLLOW_UP_LIMIT) return "user-approval";
          return review === "not-applicable" ? review : decide({ session, callId, abortSignal }, review);
        },
        response: ctx => listsActions(ctx.request.toolInput) ? reviewResponse("task-actions-target")(ctx) : sameMemberResponder(ctx),
        prompt: ({ input, callId }) => createPrompt(input, callId),
      },
      async execute(input, ctx) {
        let post;
        const requested = postTarget(input);
        if (requested !== undefined) {
          if (input.visibility === "personal") throw new Error(PERSONAL_TASK_DIRECT_CHAT_ERROR);
          const state = postDestinations.get();
          const pinned = state.calls[ctx.callId];
          if (!posts || state.turnId !== ctx.session.turn.id || !pinned || pinned.taskId) throw new Error("Request a new destination approval.");
          post = await postDestination(ctx.session.auth, requested, pinned);
        }
        const actor = await reminderActor(ctx.session.auth, input.visibility, true, post);
        const now = new Date();
        const task = createInput(input, scheduleTimeZone, now, minInterval, actor.teamOnly ? "org" : "personal", personalDefault);
        verifyButtonSchedule(task, requested);
        if (task.aisaBudgetMicros !== null && !ctx.approval) {
          throw new Error("A scheduled task with an AIsa data budget requires the user's approval.");
        }
        // The room can change after the approval policy read it.
        if (!ctx.approval) {
          const review = actor.room && await scheduleReview(ctx.session.auth, input, task, now, actor.room, post);
          if (!review || review === "user-approval" || (review !== "not-applicable" && await checkOwnTool(ctx, review) !== "approved")) {
            throw new Error("Creating this scheduled task requires the user's approval.");
          }
        }
        let consents: TaskConsent[] = [];
        if (listsActions(input)) {
          const requireSame = await claimReview("task-actions-target", await settingsActor(ctx.session.auth), ctx);
          const reviewed = await reviewActions(ctx.session, ctx.abortSignal, task.visibility, input.actions);
          requireSame(actionsPin([task.visibility], reviewed));
          consents = reviewed.map(item => item.consent);
        }
        // A call that skipped approval was allowed on a count read before execution. Recheck it under a per-member lock,
        // so concurrent calls cannot all pass. A refused call saves nothing; the next call goes to the approval policy.
        const limited = !ctx.approval && task.schedule.kind === "once";
        const redirectedDestination = post && buttonSchedule ? postLabel(post, buttonSchedule.record.locale) : null;
        const result = await transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${actor.organizationId}), hashtext(${actor.userId ?? actor.installationId}))`);
          let buttonAlreadyCreated = false;
          if (buttonSchedule) {
            const locked = await lockNextStepActionInTx(tx, buttonSchedule.orgId, buttonSchedule.memberId, buttonSchedule.token);
            if (locked?.createdTaskId) {
              const existing = await tx.query.reminder.findFirst({ where: { id: locked.createdTaskId, organizationId: actor.organizationId } });
              if (existing) {
                const sameTask = existing.title === task.title
                  && existing.instruction === task.instruction
                  && existing.chatId === actor.chatId
                  && sameReminderSchedule(scheduleFromColumns(existing), task.schedule);
                if (!userSteeredTurn || sameTask) {
                  return { row: existing, deduplicated: true, updatedAction: locked };
                }
              }
              buttonAlreadyCreated = true;
            }
          }
          const count = await tx.$count(
            tables.reminder,
            and(
              eq(tables.reminder.organizationId, actor.organizationId),
              actor.userId === null ? inArray(tables.reminder.chatId, actor.slackChatIds) : eq(tables.reminder.createdByUserId, actor.userId),
              eq(tables.reminder.executionMode, "turn"),
              isNull(tables.reminder.capMicros),
              inArray(tables.reminder.status, ["active", "paused"]),
            ),
          );
          if (count >= 30) throw new Error("You already have 30 active or paused tasks. Cancel one before creating another.");
          if (limited && actor.userId && await activeOnceTasks(tx, actor.organizationId, actor.userId) >= FOLLOW_UP_LIMIT) return null;
          const row = await createReminder({
            ...task, now, organizationId: actor.organizationId, createdByUserId: actor.userId, chatId: actor.chatId,
          }, tx);
          if (actor.userId === null && isExternalSlackSender(ctx.session.auth)) await rememberSlackDocOwner(tx, ctx.session.auth, row);
          if (consents.length) await replaceTaskConsents(row, consents, tx);
          let updatedAction: StoredNextStepActionSet | null = null;
          if (buttonSchedule && !buttonAlreadyCreated) {
            const summaryLabel = formatButtonConfirmedSummary(
              task.schedule,
              row.timeZone,
              buttonSchedule.record.locale,
              row.nextRunAt,
              input.at,
              redirectedDestination,
            );
            const nextRunLabel = row.nextRunAt
              ? (() => {
                const w = wallClock(row.nextRunAt, row.timeZone);
                return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")} ${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
              })()
              : noRun[buttonSchedule.record.locale];
            updatedAction = await updateNextStepScheduleState(
              buttonSchedule.orgId, buttonSchedule.memberId, buttonSchedule.token,
              { status: "scheduled", taskId: row.id, summaryLabel, nextRunLabel },
              { createdTaskId: row.id },
              tx,
            );
          }
          return { row, deduplicated: false, updatedAction };
        });
        if (!result) return { ok: false, error: FOLLOW_UP_LIMIT_MESSAGE } as { ok: false; error: string };
        const { row: created, deduplicated, updatedAction } = result;
        if (!deduplicated) {
          captureReminderCreated(created, reminderChatOf(ctx.session.auth.current)?.platform, "agent", "chat", consents.length);
          if (updatedAction && buttonSchedule) trackNextStepScheduleCreated(buttonSchedule.record);
        }
        if (updatedAction) await syncNextStepMessage(updatedAction).catch(() => undefined);
        await linkJobTask(ctx.session.auth.current?.attributes.webThreadId, created.id, { keep: true });
        const saved = await lookup(actor, created.id);
        const note = ctx.approval && (input.kind !== "interval" || input.at)
          ? movedNote(task.schedule, scheduleTimeZone, reviewedAt, created.nextRunAt) : undefined;
        const watch = input.gmailReply && actor.userId && scope.memberId && !deduplicated
          ? await watchGmailReply(ctx, { organizationId: actor.organizationId, userId: actor.userId, memberId: scope.memberId }, created, input.gmailReply)
          : undefined;
        return { ok: true as const, task: view(saved, post ? postLabel(post, "en") : goalChat ? reminderCopy.en.mainWeb : taskDestination(saved, "en", currentRoom)),
          ...watch, ...(note && { note: [note, watch?.note].filter(Boolean).join(" ") }) };
      },
    }),
    list_scheduled_tasks: listScheduledTasksTool(Boolean(canRunNow) && !ctx.session.parent),
    update_scheduled_task: defineTool({
      description: updateText,
      inputSchema: updateTask,
      approval: {
        async request({ callId, toolInput, session, abortSignal }) {
          try {
            const { id, slackChannel, teamsRoom, aisaBudgetUsd: budgetInput, actions, ...rest } = parseToolInput(updateTask, toolInput);
            const requested = postTarget({ slackChannel, teamsRoom });
            if (discussion && discussion !== id) throw new Error("Task unavailable in this chat.");
            const member = await reminderActor(session.auth, rest.visibility);
            const row = await lookup(member, id);
            const actor = await withRoomAccess(member, row, rest.instruction);
            const aisaBudgetMicros = usdToBudgetMicros(budgetInput);
            const update = await prepareReminderUpdate(
              actor,
              row,
              { ...rest, actions, ...(aisaBudgetMicros !== undefined ? { aisaBudgetMicros } : {}) },
              reviewedAt,
              { minIntervalMinutes: minInterval },
            );
            if (!update.ok) {
              if (update.error === "forbidden") {
                return { type: "denied", reason: `This task is unchanged. Ask ${row.createdBy?.name ?? "the creator or a workspace admin"} to change it.` };
              }
              if (update.error === "room_access_required") return { type: "denied", reason: ROOM_ACCESS_REQUIRED };
              if (update.error === "context_mode_invalid") {
                return { type: "denied", reason: "This task is unchanged. A team task always runs separately each time (contextMode task)." };
              }
              if (update.error === "interval_too_short") {
                return { type: "denied", reason: `The task could not be updated (interval_too_short): ${intervalFloorError(minInterval)}` };
              }
              if (update.error === "instruction_required" && row.visibility === "org" && rest.visibility === "personal") {
                return { type: "denied", reason: "Switching a team task to personal requires supplying the full instruction so the user can review and approve it." };
              }
              return { type: "denied", reason: `The task could not be updated (${update.error}).` };
            }
            if (discussion) prepareDiscussionEdit(row, update.patch, reviewedAt);
            const policy = updatePolicy(row, update.patch, requested !== undefined);
            let post;
            if (posts && requested !== undefined) {
              requirePostMove(actor, row, posts, requested, rest.visibility);
              post = await pinDestination(session.auth, requested, session.turn.id, callId, id);
            } else if (policy === "not-applicable" && !actions?.length) return "not-applicable";
            const { reviewed, pin, shown } = await updatedActions(session, abortSignal, row, update.patch, requested !== undefined, actions);
            const effectiveBudget = update.patch.aisaBudgetMicros !== undefined ? update.patch.aisaBudgetMicros : row.aisaBudgetMicros;
            const resumed = row.status === "paused" ? update.patch.status === "active"
              : row.status === "completed" && !!update.patch.schedule && update.patch.status !== "paused";
            const reviewRun = resumed || requested !== undefined || !!update.patch.schedule;
            const schedule = update.patch.schedule ?? scheduleFromColumns(row);
            const paused = (update.patch.status ?? row.status) === "paused";
            updateTargets.set(callId ?? id, {
              title: update.patch.title ?? row.title,
              budgetMicros: effectiveBudget,
              budgetChanged: update.patch.aisaBudgetMicros !== undefined,
              visibility: update.patch.visibility,
              instruction: update.patch.instruction ?? (update.patch.visibility === "personal" ? row.instruction : undefined),
              schedule: update.patch.schedule ?? null,
              destination: reviewRun ? row : undefined,
              room: reviewRun && !requested ? await reminderRoom(scope.orgId, row.chat, destination, room) : undefined,
              nextRunAt: paused || !schedule ? null : resumed || update.patch.schedule
                ? nextSlotAfter(schedule, row.timeZone, reviewedAt) : row.nextRunAt,
              timeZone: row.timeZone,
              resumed,
            });
            if (reviewed.length || actions?.length) {
              reviewedActions.set(callId, reviewed);
              requireWholeCard(updatePrompt(parseToolInput(updateTask, toolInput), callId), session.auth.current!.authenticator);
              await pinReview("task-actions-target", await settingsActor(session.auth), session, callId, pin);
            } else if (policy === "check" && shown) {
              return await decide({ session, callId, abortSignal }, await updateCheck(session, row, update.patch, reviewedAt, post, rest.schedule?.at));
            }
            return "user-approval";
          } catch (error) {
            return { type: "denied", reason: (error as Error).message };
          }
        },
        response: optionalReviewResponse("task-actions-target", listsActions),
        prompt: ({ callId, input }) => updatePrompt(input, callId),
      },
      async execute({ id, slackChannel, teamsRoom, aisaBudgetUsd: budgetInput, actions, ...rest }, ctx) {
        const requested = postTarget({ slackChannel, teamsRoom });
        if (discussion && discussion !== id) throw new Error("Task unavailable in this chat.");
        const member = await reminderActor(ctx.session.auth, rest.visibility);
        const row = await lookup(member, id);
        const actor = await withRoomAccess(member, row, rest.instruction);
        const now = new Date();
        const aisaBudgetMicros = usdToBudgetMicros(budgetInput);
        const update = await prepareReminderUpdate(
          actor,
          row,
          { ...rest, actions, ...(aisaBudgetMicros !== undefined ? { aisaBudgetMicros } : {}) },
          now,
          { minIntervalMinutes: minInterval },
        );
        if (!update.ok) {
          if (update.error === "forbidden") throw new Error(`This task is unchanged. Ask ${row.createdBy?.name ?? "the creator or a workspace admin"} to change it.`);
          if (update.error === "room_access_required") throw new Error(ROOM_ACCESS_REQUIRED);
          if (update.error === "context_mode_invalid") throw new Error("This task is unchanged. A team task always runs separately each time (contextMode task).");
          if (update.error === "interval_too_short") throw new Error(`The task could not be updated (interval_too_short): ${intervalFloorError(minInterval)}`);
          if (update.error === "instruction_required" && row.visibility === "org" && rest.visibility === "personal") {
            throw new Error("Switching a team task to personal requires supplying the full instruction so the user can review and approve it.");
          }
          throw new Error(`The task could not be updated (${update.error}).`);
        }
        if (discussion) {
          prepareDiscussionEdit(row, update.patch, now);
          if (!actions && requested === undefined && Object.values(update.patch).every(value => value === undefined)) {
            return { ok: true, task: view(row) };
          }
        }
        const policy = updatePolicy(row, update.patch, requested !== undefined);
        const asks = policy !== "not-applicable" || Boolean(actions?.length);
        if (!ctx.approval && (policy === "user-approval" || actions?.length)) throw new Error(UPDATE_APPROVAL_REQUIRED);
        const next = asks ? await updatedActions(ctx.session, ctx.abortSignal, row, update.patch, requested !== undefined, actions) : undefined;
        if (!ctx.approval && next) {
          const post = requested !== undefined ? postDestinations.get().calls[ctx.callId] : undefined;
          if (!next.shown || next.reviewed.length || (requested !== undefined && post?.taskId !== id)) throw new Error(UPDATE_APPROVAL_REQUIRED);
          const check = await updateCheck(ctx.session, row, update.patch, now, post, rest.schedule?.at);
          if (!check || await checkOwnTool(ctx, check) !== "approved") throw new Error(UPDATE_APPROVAL_REQUIRED);
        }
        if (next && (next.reviewed.length || actions?.length)) {
          const requireSame = await claimReview("task-actions-target", await settingsActor(ctx.session.auth), ctx);
          requireSame(next.pin);
        }
        const patch: Parameters<typeof editTrackedReminder>[4] = update.patch;
        let stoppedReplyAlerts = false;
        try {
          const edited = await editTrackedReminder(actor, "agent", row.chat?.platform ?? "whatsapp", id, patch, now, async (locked, tx) => {
            if (actor.teamOnly && locked.visibility !== "org") {
              throw new Error("Scheduled task was not found in this workspace.");
            }
            if (discussion && (locked.createdByUserId !== actor.userId || locked.chatId !== row.chatId || locked.scheduleVersion !== row.scheduleVersion)) {
              throw new Error("The task changed. Read it again before editing.");
            }
            if (discussion) prepareDiscussionEdit(locked, update.patch, new Date());
            await assertLockedReminderUpdateAllowed(tx, actor, locked, { ...patch, actions });
            if (patch.instruction !== undefined && patch.instruction !== locked.instruction && locked.capMicros === null &&
                locked.kind === "once" && locked.visibility === "personal") {
              stoppedReplyAlerts = !!await tx.query.eventHandler.findFirst({
                where: { organizationId: actor.organizationId, reminderId: id, status: "active", instruction: locked.instruction },
                columns: { id: true },
              });
            }
            if (!ctx.approval && (updatePolicy(locked, update.patch, requested !== undefined) !== policy ||
                (next && (locked.chatId !== row.chatId || locked.updatedAt.getTime() !== row.updatedAt.getTime())))) {
              throw new Error(UPDATE_APPROVAL_REQUIRED);
            }
            if (next && (next.reviewed.length || !ctx.approval && !next.ended) && (locked.instruction !== row.instruction || locked.visibility !== row.visibility ||
                (!actions && stableJson(await readTaskConsents(id, tx)) !== stableJson(next.held)))) {
              throw new Error("The task changed in the meantime. Nothing was changed. Request fresh approval.");
            }
            const listed = next?.reviewed.map(item => item.consent) ?? [];
            if (next?.shown) await (actions ? replaceTaskConsents(row, listed, tx) : keepTaskConsents(id, listed, tx));
            else if (actions || next?.ended) await clearTaskConsents(id, tx);
            if (!posts || requested === undefined) return;
            const state = postDestinations.get();
            const pinned = state.calls[ctx.callId];
            if (state.turnId !== ctx.session.turn.id || pinned?.taskId !== id || locked.chatId !== row.chatId) {
              throw new Error("Request a new destination approval.");
            }
            requirePostMove(actor, { ...row, ...locked }, posts, requested, rest.visibility);
            const post = await postDestination(ctx.session.auth, requested, pinned);
            if (!ctx.approval && post.external) throw new Error(UPDATE_APPROVAL_REQUIRED);
            const threadRootId = actor.userId === null ? actor.installationId : memberScope(ctx.session.auth)?.memberId;
            if (!threadRootId || (actor.userId === null && post.connectionId !== actor.installationId)) {
              throw new Error("The destination changed.");
            }
            const chat = await ensureChat({
              organizationId: actor.organizationId, platform: posts, channelId: post.channelId, chatType: "group", threadRootId,
            }, tx);
            // A move alone normally keeps the slot. Never send a past-due run to a newly approved room.
            if (!patch.schedule && locked.nextRunAt && locked.nextRunAt <= now) {
              const schedule = scheduleFromColumns(locked);
              if (!schedule || schedule.kind === "once") throw new Error("The scheduled time passed. Choose a new time.");
              patch.schedule = schedule;
            }
            if (chat.id !== locked.chatId) await assertNoRequestedRun(tx, id);
            patch.chatId = chat.id;
            if (actor.userId === null) actor.slackChatIds.push(chat.id);
          });
          if (!edited) throw new Error("Scheduled task was not found in this workspace.");
        } catch (error) {
          if (error instanceof LockedReminderUpdateRejection) {
            if (error.code === "not_found") throw new Error("Scheduled task was not found in this workspace.");
            if (error.code === "forbidden") throw new Error(`This task is unchanged. Ask ${row.createdBy?.name ?? "the creator or a workspace admin"} to change it.`);
            if (error.code === "run_pending") throw new Error("A run of this task is about to start in its current chat. Move the task after it has started.");
            if (error.code === "room_access_required") throw new Error(ROOM_ACCESS_REQUIRED);
            if (error.code === "private_chat_task") throw new Error("This task is unchanged. Only its creator can change its instruction.");
            throw new Error("Switching a team task to personal requires supplying the full instruction so the user can review and approve it.");
          }
          throw error;
        }
        const saved = await lookup(actor, id);
        const movedTo = requested && postDestinations.get().calls[ctx.callId];
        const task = view(saved, movedTo ? postLabel(movedTo, "en") : undefined);
        const changed = patch.schedule || requested || (patch.status === "active" && row.status === "paused");
        const moved = changed && (rest.schedule?.kind !== "interval" || rest.schedule.at)
          ? movedNote(scheduleFromColumns(saved), saved.timeZone, reviewedAt, saved.nextRunAt) : undefined;
        const switched = update.patch.visibility === "org" && row.visibility !== "org" && effectiveContextMode(row) !== "task";
        const note = [moved, switched && "A team task runs separately each time, so its contextMode is now task.",
          stoppedReplyAlerts && "Tell the requester that early Gmail reply alerts have stopped because the instructions changed." +
            (saved.status === "active" ? " The reminder will still check at the scheduled time." : ""),
          next?.ended && !next.shown && `This change ended approvals its runs had. ${WITHOUT_ADVANCE_APPROVAL} Tell the person that they can approve them again in an internal chat. Do not name the steps here.`,
          next?.ended && next.shown && `This change ended approvals for these steps: ${JSON.stringify(next.held.filter(consent => !next.reviewed.some(item => item.consent === consent)).map(({ actionId, fixed, variable }) => ({ actionId, fixed, variable })))}. ${WITHOUT_ADVANCE_APPROVAL} Tell the person. To approve them again, call update_scheduled_task with actions.`,
        ].filter(Boolean).join(" ");
        return { ok: true, task, ...(note && { note }) };
      },
    }),
    ...(canRunNow && { run_scheduled_task: runScheduledTask }),
    cancel_scheduled_task: defineTool({
      description: `${cancelDescription} ${cancelScheduledSentence}`,
      inputSchema: taskId,
      approval: {
        // Check the id before asking, so the person sees which task would be cancelled and a wrong id fails without a prompt.
        async request({ callId, toolInput, session }) {
          try {
            const { id } = parseToolInput(taskId, toolInput);
            const actor = await reminderActor(session.auth);
            const row = await lookup(actor, id);
            if (!canManageReminder(actor, row)) {
              return { type: "denied", reason: `This task is unchanged. Ask ${row.createdBy?.name ?? "the creator or a workspace admin"} to cancel it.` };
            }
            cancelTargets.set(callId ?? id, { title: row.title, nextRun: row.nextRunAt ? describeInstant(row.nextRunAt, row.timeZone) : null });
            return "user-approval";
          } catch (error) {
            return { type: "denied", reason: (error as Error).message };
          }
        },
        response: sameMemberResponder,
        prompt({ callId, input }) {
          const target = (callId ? cancelTargets.get(callId) : undefined) ?? cancelTargets.get(input.id);
          const promptLocale = inferApprovalLocale(target?.title, locale);
          if (!target) return cancelQuestion[promptLocale](input.id);
          return [cancelQuestion[promptLocale](target.title), target.nextRun].filter(Boolean).join("\n");
        },
      },
      async execute({ id }, ctx) {
        const actor = await reminderActor(ctx.session.auth);
        const row = await lookup(actor, id);
        try {
          if (!await cancelTrackedReminder(actor, "agent", row.chat?.platform ?? "whatsapp", id, row.visibility)) {
            throw new Error("Scheduled task was not found in this workspace.");
          }
        } catch (error) {
          if (error instanceof LockedReminderUpdateRejection) {
            if (error.code === "not_found") throw new Error("Scheduled task was not found in this workspace.");
            throw new Error(`This task is unchanged. Ask ${row.createdBy?.name ?? "the creator or a workspace admin"} to cancel it.`);
          }
          throw error;
        }
        return { ok: true, title: row.title };
      },
    }),
  };
}

export default defineDynamic((ctx) => ctx.session.auth.current?.attributes.scheduledOccurrenceId ? scheduledRunTools(ctx) : unifiedTurn(ctx) ? null : reminderTools(ctx));

export async function checkScheduleKind(auth: MemberAuth, id: string, once: boolean) {
  const row = await lookup(await reminderActor(auth), id);
  if ((row.kind === "once") !== once) throw new Error("Task type changed. Read tasks again.");
}

export function scheduleEdits(tools: NonNullable<Awaited<ReturnType<typeof reminderTools>>>, platform?: string) {
  const { schedule_task, update_scheduled_task, run_scheduled_task } = tools;
  const schema = updateTaskSchema(minIntervalMinutesForEnv(), platform === "teams" || platform === "slack" ? platform : undefined);
  return {
    schedule_task,
    update_scheduled_task: { ...update_scheduled_task,
      description: update_scheduled_task.description!.replace("list_scheduled_tasks. Set status to paused or active to pause or resume.", "tasks.")
        .replace("edits, moves and resumes", "edits and moves").replace("contextMode, aisaBudgetUsd, pause and resume", "contextMode and aisaBudgetUsd"),
      inputSchema: schema.omit({ status: true }).extend({ actions: schema.shape.actions.describe(schema.shape.actions.description!.replace("list_scheduled_tasks", "tasks")) }),
    },
    ...(run_scheduled_task && { run_scheduled_task: { ...run_scheduled_task,
      description: run_scheduled_task.description!.replace("list_scheduled_tasks", "tasks"),
      inputSchema: runNowInput.extend({ resendRunId: runNowInput.shape.resendRunId.describe(runNowInput.shape.resendRunId.description!.replace("list_scheduled_tasks", "tasks")) }),
    } }),
  };
}
