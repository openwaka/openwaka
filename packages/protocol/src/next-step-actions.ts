import type { Locale } from "./locale";

export type NextStepChannel = "web" | "slack" | "teams";

export type NextStepScheduleSpec =
  | { kind: "weekly"; weekdays: number[]; minuteOfDay: number; timeZone: string; explicitTime: boolean; showTimeZone: boolean }
  | { kind: "monthly"; dayOfMonth: number; minuteOfDay: number; timeZone: string; explicitTime: boolean; showTimeZone: boolean }
  | { kind: "interval"; everyMinutes: number; timeZone: string; explicitTime: boolean; showTimeZone: boolean };

export type NextStepPromptAction = {
  kind: "prompt";
  label: string;
  message: string;
};

export type NextStepScheduleAction = {
  kind: "schedule";
  label: string;
  message: string;
  schedule: NextStepScheduleSpec;
  requiresSpendConfirm: boolean;
};

export type NextStepAction = NextStepPromptAction | NextStepScheduleAction;

export type NextStepScheduleFailureReason = "stopped" | "credits" | "error" | "not_saved";

export type NextStepScheduleState =
  | { status: "setting" }
  | { status: "waiting_confirmation" }
  | { status: "scheduled"; taskId: string; nextRunLabel: string; summaryLabel: string }
  | { status: "denied" }
  | { status: "failed"; reason: NextStepScheduleFailureReason };

/** Client-safe view of a saved next-step action set (web API / UI). */
export type NextStepActionSetView = {
  token: string;
  replyId: string;
  status: "open" | "claimed" | "retired";
  chosenIndex?: number;
  actions: readonly Pick<NextStepAction, "kind" | "label">[];
  scheduleState?: NextStepScheduleState;
  shown?: boolean;
};

export const NEXT_STEP_MAX_ACTIONS = 3;
export const NEXT_STEP_MAX_LABEL_CHARS = 60;
export const NEXT_STEP_MAX_MESSAGE_CHARS = 120;

const CONTROL_CHARS = /[\p{Cc}\u2028\u2029\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const WRAPPED_QUOTES = /^(?:"[^"]*"|'.*'|`[^`]*`|“[^“”]*”|„[^„“”]*[“”]|‘.*’|«[^«»]*»|»[^«»]*«|「[^「」]*」|『[^『』]*』|《[^《》]*》)$/u;
const LINK_RE = /[a-z][a-z\d+.-]*:\/\/|\bwww\.|\b[a-z\d-]+\.[a-z]{2,}\/|\]\(/i;
const COMMAND_RE = /^(?:[/!／！]|\[waka:)/i;

/** Strip a "Setall, " prefix, or the "Waka, " of a suggestion written under the former name, and validate a single clean message the member could send. */
export function normalizeMemberPrompt(raw: string, maxChars = NEXT_STEP_MAX_MESSAGE_CHARS): string | null {
  const message = /^(?:setall|waka)\s*[,，:：]\s*(.+)$/iu.exec(raw.trim())?.[1];
  if (!message) return null;
  const text = message[0]!.toUpperCase() + message.slice(1);
  if ([...text].length > maxChars || /\bNONE\b/.test(text)) return null;
  if (CONTROL_CHARS.test(text) || WRAPPED_QUOTES.test(text) || LINK_RE.test(text) || COMMAND_RE.test(text)) return null;
  return text;
}

/** Validate a short button label written by the model for a prompt button. */
export function normalizeActionLabel(raw: string, maxChars = 44): string | null {
  let text = raw.trim().replace(/^(?:setall|waka)\s*[,，:：]\s*/iu, "");
  if (!text) return null;
  if (CONTROL_CHARS.test(text) || WRAPPED_QUOTES.test(text) || LINK_RE.test(text) || COMMAND_RE.test(text)) return null;
  if ([...text].length > maxChars) return null;
  text = text[0]!.toUpperCase() + text.slice(1);
  return text;
}

/** Pad HH:MM from minuteOfDay (0..1439). */
export function formatMinuteOfDay(minuteOfDay: number): string {
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const mm = String(minuteOfDay % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Parse 24-hour "HH:MM" into minuteOfDay (0..1439), or null. */
export function parseTimeOfDay(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const hour = Number(m[1]), minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** Round a wall-clock hour/minute to the nearest half-hour for unstated schedule times. */
export function roundMinuteOfDay(hour: number, minute: number): number {
  const total = hour * 60 + minute;
  const rounded = Math.round(total / 30) * 30;
  return rounded % (24 * 60);
}

const KNOWN_TZ_LABELS: Record<Locale, Record<string, string>> = {
  zh: {
    "Asia/Shanghai": "北京时间",
    "Asia/Hong_Kong": "香港时间",
    "Asia/Taipei": "台北时间",
    "Asia/Singapore": "新加坡时间",
    "Asia/Tokyo": "东京时间",
    "Asia/Kolkata": "印度时间",
    "America/New_York": "美东时间",
    "America/Los_Angeles": "美西时间",
    "America/Chicago": "美中时间",
    "Europe/London": "伦敦时间",
    "Europe/Berlin": "柏林时间",
    "America/Sao_Paulo": "圣保罗时间",
    UTC: "UTC",
  },
  en: {
    "Asia/Shanghai": "Beijing time",
    "America/New_York": "ET",
    "America/Los_Angeles": "PT",
    "America/Chicago": "CT",
    "Europe/London": "London",
    "Europe/Berlin": "Berlin",
    "Asia/Kolkata": "IST",
    "Asia/Tokyo": "JST",
    "Asia/Singapore": "SGT",
    UTC: "UTC",
  },
  "pt-BR": {
    "America/Sao_Paulo": "Brasília",
    "Asia/Shanghai": "Pequim",
    "America/New_York": "Nova York",
    "America/Los_Angeles": "Pacífico",
    UTC: "UTC",
  },
  de: {
    "Europe/Berlin": "Berlin",
    "Asia/Shanghai": "Peking",
    "America/New_York": "New York",
    "America/Los_Angeles": "Pazifik",
    UTC: "UTC",
  },
};

export function formatTimeZoneLabel(timeZone: string, locale: Locale): string {
  return KNOWN_TZ_LABELS[locale][timeZone] ?? timeZone.split("/").at(-1)?.replaceAll("_", " ") ?? timeZone;
}

const WEEKDAY_SHORT: Record<Locale, readonly string[]> = {
  en: ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  zh: ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"],
  "pt-BR": ["", "seg", "ter", "qua", "qui", "sex", "sáb", "dom"],
  de: ["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
};

const EQUAL = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Format the cadence + time part without destination. */
export function formatScheduleCadence(spec: NextStepScheduleSpec, locale: Locale, includeTimeZone: boolean): string {
  const tz = includeTimeZone ? formatTimeZoneLabel(spec.timeZone, locale) : "";
  const withTz = (base: string) => {
    if (!tz) return base;
    return locale === "zh" ? `${base}（${tz}）` : `${base} (${tz})`;
  };
  if (spec.kind === "interval") {
    const mins = spec.everyMinutes;
    const hours = mins % 60 === 0 ? mins / 60 : null;
    if (locale === "zh") return hours ? `每 ${hours} 小时` : `每 ${mins} 分钟`;
    if (locale === "pt-BR") return hours ? (hours === 1 ? "A cada hora" : `A cada ${hours}h`) : `A cada ${mins} min`;
    if (locale === "de") return hours ? (hours === 1 ? "Stündlich" : `Alle ${hours} Std.`) : `Alle ${mins} Min.`;
    return hours ? (hours === 1 ? "Every hour" : `Every ${hours}h`) : `Every ${mins} min`;
  }
  const time = formatMinuteOfDay(spec.minuteOfDay);
  if (spec.kind === "monthly") {
    const d = spec.dayOfMonth;
    if (locale === "zh") return withTz(`每月 ${d} 日 ${time}`);
    if (locale === "pt-BR") return withTz(`Todo dia ${d} às ${time}`);
    if (locale === "de") return withTz(`Am ${d}. jeden Monats um ${time}`);
    const suffix = d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th";
    return withTz(`Monthly ${d}${suffix} ${time}`);
  }
  const days = [...new Set(spec.weekdays)].sort((a, b) => a - b);
  const all = EQUAL(days, [1, 2, 3, 4, 5, 6, 7]);
  const work = EQUAL(days, [1, 2, 3, 4, 5]);
  const names = days.map(d => WEEKDAY_SHORT[locale][d] ?? "").filter(Boolean);
  if (locale === "zh") {
    const prefix = all ? "每天" : work ? "每个工作日" : `每${names.join("、")}`;
    return withTz(`${prefix} ${time}`);
  }
  if (locale === "pt-BR") {
    const prefix = all ? "Todo dia" : work ? "Dias úteis" : names.join(", ");
    return withTz(`${prefix} às ${time}`);
  }
  if (locale === "de") {
    const prefix = all ? "Täglich" : work ? "Werktags" : names.join(", ");
    return withTz(`${prefix} um ${time}`);
  }
  const prefix = all ? "Daily" : work ? "Weekdays" : names.length === 1 ? `Every ${names[0]}` : names.join("/");
  return withTz(`${prefix} ${time}`);
}

const BUTTON_DEST: Record<Locale, { here: (cadence: string) => string; spend: string }> = {
  en: { here: (c) => `${c} here`, spend: " (confirm spend)" },
  zh: { here: (c) => c.endsWith("）") ? `${c}发到这里` : `${c} 发到这里`, spend: "（需确认花费）" },
  "pt-BR": { here: (c) => `${c} aqui`, spend: " (confirmar custo)" },
  de: { here: (c) => `${c} hier`, spend: " (Kosten bestätigen)" },
};

/** Deterministic server-rendered label for a schedule button. */
export function formatScheduleButtonLabel(
  spec: NextStepScheduleSpec,
  locale: Locale,
  requiresSpendConfirm: boolean,
): string {
  const cadence = formatScheduleCadence(spec, locale, spec.showTimeZone);
  const base = BUTTON_DEST[locale].here(cadence);
  const full = requiresSpendConfirm ? base + BUTTON_DEST[locale].spend : base;
  return [...full].length <= NEXT_STEP_MAX_LABEL_CHARS ? full : [...full].slice(0, NEXT_STEP_MAX_LABEL_CHARS - 1).join("") + "…";
}

/** Deterministic summary (always with timezone) for "已设好：…" status text. */
export function formatScheduleConfirmedSummary(spec: NextStepScheduleSpec, locale: Locale): string {
  const cadence = formatScheduleCadence(spec, locale, true);
  return BUTTON_DEST[locale].here(cadence);
}

export const NEXT_STEP_COPY: Record<Locale, {
  setting: string;
  waitingConfirmation: string;
  scheduled: (summary: string, nextRun: string) => string;
  viewOrCancel: string;
  denied: string;
  actionFailed: string;
  failed: Record<NextStepScheduleFailureReason, string>;
  requesterOnly: (name: string) => string;
  asked: (name: string, label: string) => string;
  alreadyAsked: string;
  /** The person who clicked must first finish an approval, a question or a sign-in in this thread. */
  openRequest: string;
  scheduleOnly: (name: string) => string;
  chose: (name: string, label: string) => string;
  expired: string;
  cardPrompt: string;
  scheduleActionAck: string;
  promptActionAck: string;
}> = {
  en: {
    setting: "Setting up…",
    waitingConfirmation: "Waiting for your confirmation before saving.",
    scheduled: (summary, nextRun) => `Scheduled: ${summary}. Next run: ${nextRun}.`,
    viewOrCancel: "View or cancel",
    denied: "Not scheduled: you did not approve.",
    actionFailed: "Couldn't send that right now. Just tell me directly.",
    failed: {
      stopped: "Not scheduled: stopped before finishing.",
      credits: "Not scheduled: out of team credits.",
      error: "Not scheduled: something went wrong.",
      not_saved: "Not scheduled. You can ask me directly.",
    },
    requesterOnly: (name) => `Only ${name} can use these buttons. You can reply to me directly.`,
    asked: (name, label) => `${name} asked “${label}”`,
    alreadyAsked: "You already asked this question.",
    openRequest: "I'm still waiting for you in this thread. Finish that first, then click again.",
    scheduleOnly: (name) => `Only ${name} can set this schedule.`,
    chose: (name, label) => `${name} chose: ${label}`,
    expired: "These buttons have expired. Just tell me directly.",
    cardPrompt: "Suggested next steps",
    scheduleActionAck: "Setting up your schedule…",
    promptActionAck: "Got it, working on it…",
  },
  zh: {
    setting: "正在设置…",
    waitingConfirmation: "等你确认，确认后才会设好",
    scheduled: (summary, nextRun) => `已设好：${summary}，下一次是 ${nextRun}。`,
    viewOrCancel: "查看或取消",
    denied: "没有设好：你没有同意",
    actionFailed: "刚才没发出去，直接跟我说就行。",
    failed: {
      stopped: "没有设好：已中途停止",
      credits: "没有设好：团队积分不足",
      error: "没有设好：处理时出错",
      not_saved: "没有设好，可以直接跟我说",
    },
    requesterOnly: (name) => `只有 ${name} 能用这些按钮，你可以直接跟我说。`,
    asked: (name, label) => `${name} 追问「${label}」`,
    alreadyAsked: "你已经问过这个问题了。",
    openRequest: "这个话题里还有一步在等你处理，处理完再点一次。",
    scheduleOnly: (name) => `只有 ${name} 可以设置这个定时任务。`,
    chose: (name, label) => `${name} 选了：${label}`,
    expired: "这组按钮已经过期，直接跟我说就行。",
    cardPrompt: "接下来可以直接点",
    scheduleActionAck: "正在为你设置定时任务…",
    promptActionAck: "收到，马上继续处理…",
  },
  "pt-BR": {
    setting: "Configurando…",
    waitingConfirmation: "Aguardando sua confirmação para salvar.",
    scheduled: (summary, nextRun) => `Agendado: ${summary}. Próxima execução: ${nextRun}.`,
    viewOrCancel: "Ver ou cancelar",
    denied: "Não agendado: você não aprovou.",
    actionFailed: "Não consegui enviar agora. Pode me pedir diretamente.",
    failed: {
      stopped: "Não agendado: interrompido antes de concluir.",
      credits: "Não agendado: sem créditos da equipe.",
      error: "Não agendado: ocorreu um erro.",
      not_saved: "Não agendado. Você pode me pedir diretamente.",
    },
    requesterOnly: (name) => `Só ${name} pode usar estes botões. Você pode falar diretamente comigo.`,
    asked: (name, label) => `${name} perguntou “${label}”`,
    alreadyAsked: "Você já fez esta pergunta.",
    openRequest: "Ainda estou esperando você nesta conversa. Conclua essa etapa e clique de novo.",
    scheduleOnly: (name) => `Só ${name} pode configurar este agendamento.`,
    chose: (name, label) => `${name} escolheu: ${label}`,
    expired: "Estes botões expiraram. Pode me pedir diretamente.",
    cardPrompt: "Próximos passos sugeridos",
    scheduleActionAck: "Configurando seu agendamento…",
    promptActionAck: "Certo, já estou cuidando disso…",
  },
  de: {
    setting: "Wird eingerichtet…",
    waitingConfirmation: "Wartet auf Ihre Bestätigung vor dem Speichern.",
    scheduled: (summary, nextRun) => `Geplant: ${summary}. Nächster Lauf: ${nextRun}.`,
    viewOrCancel: "Ansehen oder abbrechen",
    denied: "Nicht geplant: Sie haben nicht zugestimmt.",
    actionFailed: "Das konnte gerade nicht gesendet werden. Schreiben Sie mir einfach direkt.",
    failed: {
      stopped: "Nicht geplant: vorzeitig gestoppt.",
      credits: "Nicht geplant: Team-Guthaben aufgebraucht.",
      error: "Nicht geplant: ein Fehler ist aufgetreten.",
      not_saved: "Nicht geplant. Schreiben Sie mir einfach direkt.",
    },
    requesterOnly: (name) => `Nur ${name} kann diese Schaltflächen nutzen. Schreiben Sie mir einfach direkt.`,
    asked: (name, label) => `${name} fragt „${label}“`,
    alreadyAsked: "Sie haben diese Frage bereits gestellt.",
    openRequest: "In diesem Thread warte ich noch auf Sie. Schließen Sie das zuerst ab und klicken Sie dann erneut.",
    scheduleOnly: (name) => `Nur ${name} kann diesen Zeitplan einrichten.`,
    chose: (name, label) => `${name} wählte: ${label}`,
    expired: "Diese Schaltflächen sind abgelaufen. Schreiben Sie mir einfach direkt.",
    cardPrompt: "Vorgeschlagene nächste Schritte",
    scheduleActionAck: "Zeitplan wird eingerichtet…",
    promptActionAck: "Verstanden, wird bearbeitet…",
  },
};

export function formatScheduleStateText(state: NextStepScheduleState, locale: Locale): string {
  const c = NEXT_STEP_COPY[locale];
  switch (state.status) {
    case "setting": return c.setting;
    case "waiting_confirmation": return c.waitingConfirmation;
    case "scheduled": return c.scheduled(state.summaryLabel, state.nextRunLabel);
    case "denied": return c.denied;
    case "failed": return c.failed[state.reason];
  }
}
