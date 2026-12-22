import { randomInt } from "node:crypto";
import type { TelegramHandle } from "eve/channels/telegram";
import type { CallObservation, CallProgressData, CallRequestedData, Capability, ContentCompletedData, ContentDeltaData } from "eve/events";

import type { Locale } from "../../lib/locale";

const TELEGRAM_DRAFT_MAX_CHARS = 4000;
const DRAFT_INTERVAL_MS = 500;
const TYPING_INTERVAL_MS = 4000;
// Telegram expires an idle draft after 30 seconds.
const DRAFT_RENEW_MS = 25_000;

export type TelegramProgressState = {
  draftId?: number;
  disabled?: boolean;
  locale?: Locale;
  lastText?: string;
  lastDraftAt?: number;
  lastTypingAt?: number;
  lastAction?: "typing" | "upload_document";
  streamPartId?: string;
  streamText?: string;
  narration?: string;
};

type State = { telegramProgress?: TelegramProgressState };
type Auth = { attributes?: Record<string, unknown> } | null | undefined;
type Context = {
  state: State;
  telegram: Pick<TelegramHandle, "chatId" | "chatType" | "messageThreadId" | "request" | "startTyping">;
  auth: Auth;
  isLinked: () => Promise<boolean>;
};

const labels = {
  thinking: { en: "Thinking…", zh: "思考中…", "pt-BR": "Pensando…", de: "Denkt nach…" },
  web_search: { en: "Searching the web…", zh: "正在搜索网页…", "pt-BR": "Pesquisando na web…", de: "Durchsucht das Web…" },
  web_fetch: { en: "Reading a web page…", zh: "正在阅读网页…", "pt-BR": "Lendo uma página da web…", de: "Liest eine Webseite…" },
  bash: { en: "Running a command…", zh: "正在运行命令…", "pt-BR": "Executando um comando…", de: "Führt einen Befehl aus…" },
  send_file: { en: "Sending a file…", zh: "正在发送文件…", "pt-BR": "Enviando um arquivo…", de: "Sendet eine Datei…" },
  read_file: { en: "Reading a file…", zh: "正在读取文件…", "pt-BR": "Lendo um arquivo…", de: "Liest eine Datei…" },
  write_file: { en: "Writing a file…", zh: "正在写入文件…", "pt-BR": "Gravando um arquivo…", de: "Schreibt eine Datei…" },
  edit_file: { en: "Editing a file…", zh: "正在编辑文件…", "pt-BR": "Editando um arquivo…", de: "Bearbeitet eine Datei…" },
  skill: { en: "Loading a skill…", zh: "正在加载技能…", "pt-BR": "Carregando uma habilidade…", de: "Lädt einen Skill…" },
  connector: { en: "Using a connected service…", zh: "正在使用已连接的服务…", "pt-BR": "Usando um serviço conectado…", de: "Nutzt einen verbundenen Dienst…" },
  working: { en: "Working…", zh: "处理中…", "pt-BR": "Trabalhando…", de: "Arbeitet…" },
} satisfies Record<string, Record<Locale, string>>;

export function isScheduledTelegramTurn(auth: Auth) {
  return typeof auth?.attributes?.scheduledSegmentId === "string" ||
    typeof auth?.attributes?.scheduledOccurrenceId === "string";
}

export function clearTelegramProgress(state: State) {
  delete state.telegramProgress;
}

/**
 * Retire the current draft when an approval or sign-in card is posted mid-turn, while keeping
 * progress tracking ready on a fresh draft ID once the interaction settles and the turn resumes.
 */
export function resetTelegramProgressForInteraction(state: State) {
  const current = state.telegramProgress;
  if (!current) return;
  let nextDraftId = randomInt(1, 0x80000000);
  if (nextDraftId === current.draftId) nextDraftId = nextDraftId === 0x7fffffff ? 1 : nextDraftId + 1;
  state.telegramProgress = {
    draftId: nextDraftId,
    locale: current.locale,
    ...(current.disabled && { disabled: true }),
  };
}

function active(ctx: Context) {
  return isScheduledTelegramTurn(ctx.auth) ? undefined : ctx.state.telegramProgress;
}

function firstLine(text: string) {
  const line = text.trim().split(/[\r\n]/u, 1)[0].trimEnd();
  return line.length <= 120 ? line : line.slice(0, 119).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

function includesArgument(text: string, input: CallRequestedData["input"]): boolean {
  if (typeof input === "string") return !!input.trim() && text.includes(input.trim());
  return input != null && typeof input === "object" && Object.values(input).some(value => includesArgument(text, value));
}

function displayLabel(label: string | undefined, name: string, input: CallRequestedData["input"]) {
  const text = label?.trim();
  if (!text || text === name || /\b\w+_\w+\b/u.test(text)) return undefined;
  // Eve can put a command, URL, query or path in a label. Large inputs may only have an inputRef.
  if (includesArgument(text, input) || (input === undefined && /^(?:Run|Fetch|Search|Read|Write|Edit|Find)\s/u.test(text))) return undefined;
  return firstLine(text);
}

function toolStatus(capability: Capability, input: CallRequestedData["input"], locale: Locale) {
  const label = displayLabel(capability.label, capability.name, input);
  if (label) return label;
  const name = capability.name;
  if (capability.kind === "skill" || name === "eve__skill") return labels.skill[locale];
  if (/^(?:connector|mcp)_/.test(name)) return labels.connector[locale];
  return Object.hasOwn(labels, name) ? labels[name as keyof typeof labels][locale] : labels.working[locale];
}

async function refreshTyping(ctx: Context, progress: TelegramProgressState, action: "typing" | "upload_document") {
  const now = Date.now();
  if (progress.lastAction === action && progress.lastTypingAt !== undefined && now - progress.lastTypingAt < TYPING_INTERVAL_MS) return;
  progress.lastAction = action;
  progress.lastTypingAt = now;
  try {
    await ctx.telegram.startTyping(action);
  } catch {
    // Typing is best effort, independently of draft and final delivery.
  }
}

async function pushDraft(ctx: Context, progress: TelegramProgressState, text: string, immediate = false) {
  if (ctx.telegram.chatType !== "private" || !progress.draftId || progress.disabled || !text.trim()) return;
  const now = Date.now();
  const elapsed = now - (progress.lastDraftAt ?? -Infinity);
  if ((text === progress.lastText && elapsed < DRAFT_RENEW_MS) || (!immediate && elapsed < DRAFT_INTERVAL_MS)) return;
  progress.lastDraftAt = now;
  try {
    // A link can move to another team during a long turn. Check only when actually sending.
    if (!await ctx.isLinked()) {
      progress.disabled = true;
      return;
    }
    const { chatId, messageThreadId } = ctx.telegram;
    const { ok, body } = await ctx.telegram.request("sendMessageDraft", {
      chat_id: chatId, draft_id: progress.draftId, text,
      ...(messageThreadId !== undefined && { message_thread_id: messageThreadId }),
    });
    if (!ok || (typeof body === "object" && body !== null && "ok" in body && body.ok === false)) progress.disabled = true;
    else progress.lastText = text;
  } catch {
    progress.disabled = true;
  }
}

export async function handleTelegramTurnStarted(ctx: Context, locale: Locale) {
  clearTelegramProgress(ctx.state);
  if (isScheduledTelegramTurn(ctx.auth)) return;
  const progress: TelegramProgressState = { draftId: randomInt(1, 0x80000000), locale };
  ctx.state.telegramProgress = progress;
  await refreshTyping(ctx, progress, "typing");
  await pushDraft(ctx, progress, labels.thinking[locale], true);
}

export async function handleTelegramCallRequested({ data }: { data: CallRequestedData }, ctx: Context) {
  const progress = active(ctx);
  const { capability, owner } = data;
  if (!progress || "callId" in owner || capability.hidden || capability.kind === "control") return;
  delete progress.streamPartId;
  delete progress.streamText;
  const status = progress.narration ?? toolStatus(capability, data.input, progress.locale ?? "en");
  delete progress.narration;
  await refreshTyping(ctx, progress, capability.name === "send_file" ? "upload_document" : "typing");
  await pushDraft(ctx, progress, status, true);
}

export async function handleTelegramCallProgress(
  { data }: { data: CallProgressData },
  ctx: Context & { call: Pick<CallObservation, "name" | "parentCallId" | "hidden" | "kind" | "input"> | undefined },
) {
  const progress = active(ctx);
  const call = ctx.call;
  if (!progress || !call || call.parentCallId !== undefined || call.hidden || call.kind === "control") return;
  await refreshTyping(ctx, progress, call.name === "send_file" ? "upload_document" : "typing");
  const label = displayLabel(data.label, call.name, call.input) ?? progress.lastText;
  if (label) await pushDraft(ctx, progress, label);
}

export async function handleTelegramContentDelta({ data }: { data: ContentDeltaData }, ctx: Context) {
  const progress = active(ctx);
  if (!progress) return;
  const samePart = progress.streamPartId === data.partId;
  // Eve announces the kind once. Untyped chunks must belong to the last announced text part.
  if (data.kind === undefined ? !samePart : data.kind !== "text") return;
  await refreshTyping(ctx, progress, "typing");
  if (ctx.telegram.chatType !== "private" || progress.disabled) return;
  const text = (samePart ? progress.streamText ?? "" : "") + data.delta;
  progress.streamPartId = data.partId;
  progress.streamText = text.slice(0, TELEGRAM_DRAFT_MAX_CHARS);
  // Reserve the last code unit if the draft limit falls in the middle of a surrogate pair.
  if (progress.streamText.length === TELEGRAM_DRAFT_MAX_CHARS) {
    progress.streamText = progress.streamText.replace(/[\uD800-\uDBFF]$/u, "…");
  }
  await pushDraft(ctx, progress, progress.streamText.replace(/[\uD800-\uDBFF]$/u, ""), !samePart);
}

export async function handleTelegramContentCompleted({ data }: { data: ContentCompletedData }, ctx: Context) {
  const progress = active(ctx);
  if (!progress || data.kind !== "text") return;
  // A replacement generation can reuse the same draft, without the interrupted text.
  delete progress.streamPartId;
  delete progress.streamText;
  if (data.interrupted) return;
  if (data.phase === "reply") return clearTelegramProgress(ctx.state);
  if (data.phase !== "narration" || typeof data.value !== "string") return;
  const status = firstLine(data.value);
  if (status) {
    progress.narration = status;
    await pushDraft(ctx, progress, status, true);
  }
}
