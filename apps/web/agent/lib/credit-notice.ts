import { billingEnabled, db, readAvailableCredits } from "@waka/db";
import { readCreditUsd } from "@waka/db/credits";
import { calls, parts, runs, type SessionView, type TurnSettledData } from "eve/events";
import { createHash } from "node:crypto";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { adminsTold, claimLowCreditNotice, readLowCreditNotice } from "../../lib/billing/low-credit-notice";
import { formatCredits } from "../../lib/credits";
import { isLocale, type Locale } from "../../lib/locale";
import { teamAdminRecipients } from "../../lib/notification-emails";
import { consoleUrl } from "../../lib/org-link";
import { adminNames, namesOf } from "./runtime-capabilities";
import { memberScope, record, type MemberAuth } from "./tool-support";
import { hasCompetingLowBalanceLease, LOW_BALANCE_LEASE_THRESHOLD_MICROS } from "./turn-credits";

const outOfCredits = {
  en: {
    admin: (url: string) => `Your team is out of credits. Go to [Billing](${url}).`,
    member: "Your team is out of credits. Ask an admin to top up.",
    plain: "Your team is out of credits.",
  },
  zh: {
    admin: (url: string) => `你的团队积分已用完。请前往[账单](${url})。`,
    member: "你的团队积分已用完。请联系管理员充值。",
    plain: "你的团队积分已用完。",
  },
  "pt-BR": {
    admin: (url: string) => `Sua equipe está sem créditos. Acesse [Faturamento](${url}).`,
    member: "Sua equipe está sem créditos. Peça a um administrador para adicionar créditos.",
    plain: "Sua equipe está sem créditos.",
  },
  de: {
    admin: (url: string) => `Das Team hat kein Guthaben mehr. Öffnen Sie die [Abrechnung](${url}).`,
    member: "Das Team hat kein Guthaben mehr. Bitten Sie einen Admin, Guthaben aufzuladen.",
    plain: "Das Team hat kein Guthaben mehr.",
  },
};

/** Credits ran out after the turn had already called the model, so the request is unfinished. */
const outOfCreditsUnfinished = {
  en: {
    admin: (url: string) => `Your team ran out of credits, so I stopped before finishing. Add credits in [Billing](${url}), then ask me to continue.`,
    member: "Your team ran out of credits, so I stopped before finishing. Ask an admin to top up, then ask me to continue.",
    plain: "Your team ran out of credits, so I stopped before finishing. Once it has credits, ask me to continue.",
  },
  zh: {
    admin: (url: string) => `团队积分已用完，这个请求还没做完就停止了。请前往[账单](${url})充值，然后让我继续。`,
    member: "团队积分已用完，这个请求还没做完就停止了。请联系管理员充值，然后让我继续。",
    plain: "团队积分已用完，这个请求还没做完就停止了。有积分后，让我继续即可。",
  },
  "pt-BR": {
    admin: (url: string) => `Os créditos da sua equipe acabaram e eu parei antes de terminar. Adicione créditos em [Faturamento](${url}) e depois peça para eu continuar.`,
    member: "Os créditos da sua equipe acabaram e eu parei antes de terminar. Peça a um administrador para adicionar créditos e depois peça para eu continuar.",
    plain: "Os créditos da sua equipe acabaram e eu parei antes de terminar. Quando houver créditos, peça para eu continuar.",
  },
  de: {
    admin: (url: string) => `Das Guthaben des Teams ist aufgebraucht, deshalb habe ich vor dem Abschluss angehalten. Laden Sie in der [Abrechnung](${url}) Guthaben auf und bitten Sie mich dann, weiterzumachen.`,
    member: "Das Guthaben des Teams ist aufgebraucht, deshalb habe ich vor dem Abschluss angehalten. Bitten Sie einen Admin, Guthaben aufzuladen, und bitten Sie mich dann, weiterzumachen.",
    plain: "Das Guthaben des Teams ist aufgebraucht, deshalb habe ich vor dem Abschluss angehalten. Sobald wieder Guthaben da ist, bitten Sie mich, weiterzumachen.",
  },
};

/** The same two notices for a member, around the sentence that names the admins. */
const askAdmins = {
  en: {
    ask: (names: string) => `Ask an admin${names && ` (${names})`} to add credits.`, told: (names: string) => `I’ve told the admins (${names}).`,
    empty: (admins: string) => `Your team is out of credits. ${admins} After a top-up, ask me to continue.`,
    stopped: (admins: string) => `Your team ran out of credits, so I stopped before finishing. ${admins} After a top-up, ask me to continue.`,
  },
  zh: {
    ask: (names: string) => `请联系管理员${names && `（${names}）`}充值。`, told: (names: string) => `已通知管理员（${names}）。`,
    empty: (admins: string) => `你的团队积分已用完。${admins}充值后回来说一声「继续」。`,
    stopped: (admins: string) => `团队积分已用完，这个请求还没做完就停止了。${admins}充值后回来说一声「继续」。`,
  },
  "pt-BR": {
    ask: (names: string) => `Peça a um administrador${names && ` (${names})`} para adicionar créditos.`, told: (names: string) => `Já avisei os administradores (${names}).`,
    empty: (admins: string) => `Sua equipe está sem créditos. ${admins} Depois da recarga, peça para eu continuar.`,
    stopped: (admins: string) => `Os créditos da sua equipe acabaram e eu parei antes de terminar. ${admins} Depois da recarga, peça para eu continuar.`,
  },
  de: {
    ask: (names: string) => `Bitten Sie einen Admin${names && ` (${names})`}, Guthaben aufzuladen.`, told: (names: string) => `Die Admins (${names}) sind informiert.`,
    empty: (admins: string) => `Das Team hat kein Guthaben mehr. ${admins} Bitten Sie mich nach dem Aufladen, weiterzumachen.`,
    stopped: (admins: string) => `Das Guthaben des Teams ist aufgebraucht, deshalb habe ich vor dem Abschluss angehalten. ${admins} Bitten Sie mich nach dem Aufladen, weiterzumachen.`,
  },
};

/**
 * Whom to ask for credits, by name. It says that the admins know only once the DM about the empty balance reached all of
 * them. For chats inside the team only: `named` is false where outsiders may read along.
 */
export async function adminsForCredits(orgId: string, locale: Locale, named = true) {
  const { ask, told } = askAdmins[locale];
  if (!named) return ask("");
  try {
    const reached = await adminsTold(orgId) && namesOf((await teamAdminRecipients(orgId))?.recipients ?? []);
    return reached ? told(reached) : ask(await adminNames(orgId));
  } catch {
    return ask("");
  }
}

const lowBalanceBusy = {
  en: {
    admin: (url: string) => `Your team's credit balance is low and another request is already running. Retry once it finishes or add credits in [Billing](${url}).`,
    member: "Your team's credit balance is low and another request is already running. Retry once it finishes or ask an admin to add credits.",
    plain: "Your team's credit balance is low and another request is already running. Retry once it finishes.",
  },
  zh: {
    admin: (url: string) => `你的团队余额较低且已有其他请求正在运行。请等待当前请求完成后重试，或前往[账单](${url})充值。`,
    member: "你的团队余额较低且已有其他请求正在运行。请等待当前请求完成后重试，或联系管理员充值。",
    plain: "你的团队余额较低且已有其他请求正在运行。请等待当前请求完成后重试。",
  },
  "pt-BR": {
    admin: (url: string) => `O saldo de créditos da sua equipe está baixo e outro pedido já está em andamento. Tente novamente quando terminar ou adicione créditos em [Faturamento](${url}).`,
    member: "O saldo de créditos da sua equipe está baixo e outro pedido já está em andamento. Tente novamente quando terminar ou peça a um administrador para adicionar créditos.",
    plain: "O saldo de créditos da sua equipe está baixo e outro pedido já está em andamento. Tente novamente quando terminar.",
  },
  de: {
    admin: (url: string) => `Das Guthaben des Teams ist niedrig und eine andere Anfrage läuft bereits. Versuchen Sie es nach deren Abschluss erneut oder laden Sie Guthaben in der [Abrechnung](${url}) auf.`,
    member: "Das Guthaben des Teams ist niedrig und eine andere Anfrage läuft bereits. Versuchen Sie es nach deren Abschluss erneut oder bitten Sie einen Admin, Guthaben aufzuladen.",
    plain: "Das Guthaben des Teams ist niedrig und eine andere Anfrage läuft bereits. Versuchen Sie es nach deren Abschluss erneut.",
  },
};

// The team has credits, but jobs that have not finished billing hold all of them. Topping up or waiting both work.
const creditsHeld = {
  en: {
    admin: (url: string) => `Your team's remaining credits are held by tasks still in progress. Retry once they finish or add credits in [Billing](${url}).`,
    member: "Your team's remaining credits are held by tasks still in progress. Retry once they finish or ask an admin to add credits.",
    plain: "Your team's remaining credits are held by tasks still in progress. Retry once they finish.",
  },
  zh: {
    admin: (url: string) => `你的团队剩余积分已被进行中的任务暂时占用。请等任务完成后重试，或前往[账单](${url})充值。`,
    member: "你的团队剩余积分已被进行中的任务暂时占用。请等任务完成后重试，或联系管理员充值。",
    plain: "你的团队剩余积分已被进行中的任务暂时占用。请等任务完成后重试。",
  },
  "pt-BR": {
    admin: (url: string) => `Os créditos restantes da sua equipe estão reservados por tarefas ainda em andamento. Tente novamente quando terminarem ou adicione créditos em [Faturamento](${url}).`,
    member: "Os créditos restantes da sua equipe estão reservados por tarefas ainda em andamento. Tente novamente quando terminarem ou peça a um administrador para adicionar créditos.",
    plain: "Os créditos restantes da sua equipe estão reservados por tarefas ainda em andamento. Tente novamente quando terminarem.",
  },
  de: {
    admin: (url: string) => `Das restliche Guthaben des Teams ist durch noch laufende Aufgaben reserviert. Versuchen Sie es nach deren Abschluss erneut oder laden Sie Guthaben in der [Abrechnung](${url}) auf.`,
    member: "Das restliche Guthaben des Teams ist durch noch laufende Aufgaben reserviert. Versuchen Sie es nach deren Abschluss erneut oder bitten Sie einen Admin, Guthaben aufzuladen.",
    plain: "Das restliche Guthaben des Teams ist durch noch laufende Aufgaben reserviert. Versuchen Sie es nach deren Abschluss erneut.",
  },
};

/** Ends the Teams notice of a team without credits. */
const creditsHelp = {
  en: { admin: "You can manage credits in the Waka web console.", member: "Please contact a team admin." },
  zh: { admin: "你可以在 Waka 网页控制台管理积分。", member: "请联系团队管理员。" },
  "pt-BR": { admin: "Você pode gerenciar os créditos no console web da Waka.", member: "Fale com um administrador da equipe." },
  de: { admin: "Sie können das Guthaben in der Waka-Webkonsole verwalten.", member: "Wenden Sie sich an einen Team-Admin." },
};

/** Whom to ask in Teams, without asking for payment. */
export const teamsCreditsContact = (locale: Locale) => creditsHelp[locale].member;

const lowCredits = {
  en: {
    low: (credits: string, url: string) => `Your team has ${credits} credits left. Add credits in [Billing](${url}) before Waka pauses.`,
    capped: (credits: string, url: string) => `Auto top-up reached its limit for this billing period. Your team has ${credits} credits left. Raise the limit or add credits in [Billing](${url}) before Waka pauses.`,
  },
  zh: {
    low: (credits: string, url: string) => `你的团队还剩 ${credits} 积分。请在 Waka 暂停前到[账单](${url})充值。`,
    capped: (credits: string, url: string) => `自动充值已达到本账单周期的上限，你的团队还剩 ${credits} 积分。请在 Waka 暂停前到[账单](${url})调高上限或充值。`,
  },
  "pt-BR": {
    low: (credits: string, url: string) => `Sua equipe tem ${credits} créditos restantes. Adicione créditos em [Faturamento](${url}) antes que o Waka pause.`,
    capped: (credits: string, url: string) => `A recarga automática atingiu o limite deste período de cobrança. Sua equipe tem ${credits} créditos restantes. Aumente o limite ou adicione créditos em [Faturamento](${url}) antes que o Waka pause.`,
  },
  de: {
    low: (credits: string, url: string) => `Das Team hat noch ${credits} Credits. Laden Sie in der [Abrechnung](${url}) Guthaben auf, bevor Waka pausiert.`,
    capped: (credits: string, url: string) => `Das automatische Aufladen hat das Limit dieses Abrechnungszeitraums erreicht. Das Team hat noch ${credits} Credits. Erhöhen Sie das Limit oder laden Sie in der [Abrechnung](${url}) Guthaben auf, bevor Waka pausiert.`,
  },
};

type ChatMember = { orgId: string; memberId: string | null; userId: string | null };
type NoticeMember = { role: string; locale: string | null };

function noticeMember(scope: ChatMember & { memberId: string; userId: string }): Promise<NoticeMember | null> {
  return db.query.member
    .findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { role: true },
      with: { user: { columns: { locale: true } } },
    })
    .then((row) => row ? { role: row.role, locale: row.user.locale } : null);
}

/** A person's Stop ends the call without a result. A cancelled result means that a hook stopped the browser agent. */
const browserStopped = (view: SessionView, turnId: string) =>
  calls(view, { turnId }).some(({ name, output }) => name === "use_browser" && record(output)?.status === "cancelled");

type CreditNotice = {
  /** The team had no credits left before the turn called the model. */
  unstarted: boolean;
  /** What anyone in the chat may read. It never points to Billing. */
  member: string;
  /** Credits ran out: the member's text for a chat inside the team, with the names of the admins. */
  named?: () => Promise<string>;
  /** Admins only: the same notice with a Billing link. */
  admin?: string;
  /** For Teams, where Microsoft allows neither payment links nor text that asks for payment on phones. */
  teams: string;
};

/**
 * Eve omits the cancelling hook from the delivery, so confirm an empty balance, or one that pending jobs hold in full, on
 * any cancellation, or a competing
 * low-balance lease on one before the first model call or after the browser agent was stopped. `started` is for a caller
 * without a session view.
 */
export async function readCreditNotice(
  data: TurnSettledData,
  scope: ChatMember | null,
  options: { view?: SessionView; started?: boolean; webMember?: NoticeMember; sessionId?: string },
): Promise<CreditNotice | null> {
  const { view, webMember, sessionId } = options;
  if (data.outcome !== "cancelled" || !billingEnabled() || !scope?.memberId || !scope.userId) return null;
  // The last model call can spend the final credits on a complete answer, which needs no notice.
  if (view && parts(view, { turnId: data.turnId }).some((part) => part.phase === "reply" && !part.interrupted)) return null;
  const started = options.started ?? Boolean(view && runs(view, { turnId: data.turnId }).length);
  const credits = await readAvailableCredits(scope.orgId);
  // What is left to spend after the holds of jobs that have not settled.
  const balance = credits.available;
  let kind: "exhausted" | "held" | "low_balance_busy" | null = null;
  if (credits.balance <= BigInt(0)) {
    kind = "exhausted";
  } else if (balance <= BigInt(0)) {
    kind = "held";
  } else if (
    // Once the turn has started, the member may have stopped it themselves, so another turn's lease proves nothing
    // unless a hook stopped the browser agent.
    (!started || (view && browserStopped(view, data.turnId))) && balance <= LOW_BALANCE_LEASE_THRESHOLD_MICROS &&
    await hasCompetingLowBalanceLease({ orgId: scope.orgId, sessionId, turnId: data.turnId })
  ) {
    kind = "low_balance_busy";
  }
  if (!kind) return null;
  const member = webMember ?? await noticeMember({ ...scope, memberId: scope.memberId, userId: scope.userId });
  if (!member) return null;
  const locale = isLocale(member.locale) ? member.locale : "en";
  const copy = kind === "exhausted" ? (started ? outOfCreditsUnfinished : outOfCredits)[locale]
    : kind === "held" ? creditsHeld[locale] : lowBalanceBusy[locale];
  const unstarted = kind === "exhausted" && !started;
  const admin = isOrgAdminRole(member.role);
  const teams = kind === "exhausted" ? copy.plain + (locale === "zh" ? "" : " ") + creditsHelp[locale][admin ? "admin" : "member"] : copy.plain;
  if (!admin) return { unstarted, member: copy.member, teams,
    ...(kind === "exhausted" && { named: async () => askAdmins[locale][started ? "stopped" : "empty"](await adminsForCredits(scope.orgId, locale)) }) };
  const url = webMember ? "/billing" : consoleUrl("/billing", scope.orgId);
  return { unstarted, member: copy.member, admin: copy.admin(url), teams };
}

/** The notice as one text, with a Billing link for admins. For one person's chat or a room inside the team. */
export async function creditNotice(...args: Parameters<typeof readCreditNotice>): Promise<string | null> {
  const notice = await readCreditNotice(...args);
  return notice && (notice.admin ?? await notice.named?.() ?? notice.member);
}

/** The member of an interactive turn for lowCreditNotice. Scheduled runs never get the warning. */
export function lowCreditScope(auth: MemberAuth["current"]): ChatMember | null {
  if (!auth || auth.attributes.scheduledOccurrenceId || typeof auth.attributes.scheduledSegmentId === "string") return null;
  return memberScope({ current: auth });
}

/**
 * A low-credit warning that billing held for the team's admins (see docs/billing.md#emails), shown once after a
 * completed turn of an admin. Callers pass direct chats only. Web chat passes its member (or a loader for it) and gets
 * a relative Billing link; its live reply and its saved history claim the same warning for the same turn.
 */
export async function lowCreditNotice(
  data: TurnSettledData,
  scope: ChatMember | null,
  options: { sessionId: string; webMember?: NoticeMember | (() => Promise<NoticeMember | null>) },
): Promise<string | null> {
  if (data.outcome !== "completed" || !billingEnabled() || !scope?.memberId || !scope.userId) return null;
  const { memberId, userId } = scope;
  const turn = createHash("sha256").update(JSON.stringify([options.sessionId, data.turnId])).digest("hex");
  try {
    const held = await readLowCreditNotice(scope.orgId, turn);
    if (!held) return null;
    const { webMember } = options;
    const member = typeof webMember === "function" ? await webMember() : webMember ?? await noticeMember({ ...scope, memberId, userId });
    if (!member || !isOrgAdminRole(member.role) || !await claimLowCreditNotice(scope.orgId, held, turn)) return null;
    const locale = isLocale(member.locale) ? member.locale : "en";
    return lowCredits[locale][held.kind](
      formatCredits(held.balance, locale, readCreditUsd()),
      webMember ? "/billing" : consoleUrl("/billing", scope.orgId),
    );
  } catch {
    // The reply is already out; a missed warning waits for the admin's next turn.
    console.warn("Could not read the low-credit notice");
    return null;
  }
}
