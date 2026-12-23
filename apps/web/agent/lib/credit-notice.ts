import { billingEnabled, db, readAvailableCredits } from "@waka/db";
import { calls, runs, type SessionView, type TurnSettledData } from "eve/events";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { authBaseURL } from "../../lib/auth/origin";
import { isLocale } from "../../lib/locale";
import { record } from "./tool-support";
import { hasCompetingLowBalanceLease, LOW_BALANCE_LEASE_THRESHOLD_MICROS } from "./turn-credits";

const outOfCredits = {
  en: {
    admin: (url: string) => `Your team is out of credits. Go to [Billing](${url}).`,
    member: "Your team is out of credits. Ask an admin to top up.",
  },
  zh: {
    admin: (url: string) => `你的团队积分已用完。请前往[账单](${url})。`,
    member: "你的团队积分已用完。请联系管理员充值。",
  },
  "pt-BR": {
    admin: (url: string) => `Sua equipe está sem créditos. Acesse [Faturamento](${url}).`,
    member: "Sua equipe está sem créditos. Peça a um administrador para adicionar créditos.",
  },
  de: {
    admin: (url: string) => `Das Team hat kein Guthaben mehr. Öffnen Sie die [Abrechnung](${url}).`,
    member: "Das Team hat kein Guthaben mehr. Bitten Sie einen Admin, Guthaben aufzuladen.",
  },
};

const lowBalanceBusy = {
  en: {
    admin: (url: string) => `Your team's credit balance is low and another request is already running. Retry once it finishes or add credits in [Billing](${url}).`,
    member: "Your team's credit balance is low and another request is already running. Retry once it finishes or ask an admin to add credits.",
  },
  zh: {
    admin: (url: string) => `你的团队余额较低且已有其他请求正在运行。请等待当前请求完成后重试，或前往[账单](${url})充值。`,
    member: "你的团队余额较低且已有其他请求正在运行。请等待当前请求完成后重试，或联系管理员充值。",
  },
  "pt-BR": {
    admin: (url: string) => `O saldo de créditos da sua equipe está baixo e outro pedido já está em andamento. Tente novamente quando terminar ou adicione créditos em [Faturamento](${url}).`,
    member: "O saldo de créditos da sua equipe está baixo e outro pedido já está em andamento. Tente novamente quando terminar ou peça a um administrador para adicionar créditos.",
  },
  de: {
    admin: (url: string) => `Das Guthaben des Teams ist niedrig und eine andere Anfrage läuft bereits. Versuchen Sie es nach deren Abschluss erneut oder laden Sie Guthaben in der [Abrechnung](${url}) auf.`,
    member: "Das Guthaben des Teams ist niedrig und eine andere Anfrage läuft bereits. Versuchen Sie es nach deren Abschluss erneut oder bitten Sie einen Admin, Guthaben aufzuladen.",
  },
};

// The team has credits, but jobs that have not finished billing hold all of them. Topping up or waiting both work.
const creditsHeld = {
  en: {
    admin: (url: string) => `Your team's remaining credits are held by tasks still in progress. Retry once they finish or add credits in [Billing](${url}).`,
    member: "Your team's remaining credits are held by tasks still in progress. Retry once they finish or ask an admin to add credits.",
  },
  zh: {
    admin: (url: string) => `你的团队剩余积分已被进行中的任务暂时占用。请等任务完成后重试，或前往[账单](${url})充值。`,
    member: "你的团队剩余积分已被进行中的任务暂时占用。请等任务完成后重试，或联系管理员充值。",
  },
  "pt-BR": {
    admin: (url: string) => `Os créditos restantes da sua equipe estão reservados por tarefas ainda em andamento. Tente novamente quando terminarem ou adicione créditos em [Faturamento](${url}).`,
    member: "Os créditos restantes da sua equipe estão reservados por tarefas ainda em andamento. Tente novamente quando terminarem ou peça a um administrador para adicionar créditos.",
  },
  de: {
    admin: (url: string) => `Das restliche Guthaben des Teams ist durch noch laufende Aufgaben reserviert. Versuchen Sie es nach deren Abschluss erneut oder laden Sie Guthaben in der [Abrechnung](${url}) auf.`,
    member: "Das restliche Guthaben des Teams ist durch noch laufende Aufgaben reserviert. Versuchen Sie es nach deren Abschluss erneut oder bitten Sie einen Admin, Guthaben aufzuladen.",
  },
};

type ChatMember = { orgId: string; memberId: string | null; userId: string | null };
type NoticeMember = { role: string; locale: string | null };

/** A person's Stop ends the call without a result. A cancelled result means that a hook stopped the browser agent. */
const browserStopped = (view: SessionView, turnId: string) =>
  calls(view, { turnId }).some(({ name, output }) => name === "use_browser" && record(output)?.status === "cancelled");

/**
 * Eve omits the cancelling hook from the delivery, so confirm the balance or low-balance lease on a cancellation before
 * the first model call, or after the browser agent was stopped.
 */
export async function creditNotice(
  data: TurnSettledData,
  scope: ChatMember | null,
  options: { view?: SessionView; webMember?: NoticeMember; sessionId?: string },
): Promise<string | null> {
  const { view, webMember, sessionId } = options;
  if (data.outcome !== "cancelled" || !billingEnabled() ||
      (view && runs(view, { turnId: data.turnId }).length && !browserStopped(view, data.turnId)) || !scope?.memberId || !scope.userId) return null;
  const credits = await readAvailableCredits(scope.orgId);
  const balance = credits.available;
  let kind: "exhausted" | "held" | "low_balance_busy" | null = null;
  if (credits.balance <= BigInt(0)) {
    kind = "exhausted";
  } else if (balance <= BigInt(0)) {
    kind = "held";
  } else if (
    balance <= LOW_BALANCE_LEASE_THRESHOLD_MICROS &&
    await hasCompetingLowBalanceLease({ orgId: scope.orgId, sessionId, turnId: data.turnId })
  ) {
    kind = "low_balance_busy";
  }
  if (!kind) return null;
  const member = webMember ?? await db.query.member
    .findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { role: true },
      with: { user: { columns: { locale: true } } },
    })
    .then((row) => row ?? null)
    .then((row) => row && { role: row.role, locale: row.user.locale });
  if (!member) return null;
  const locale = isLocale(member.locale) ? member.locale : "en";
  const copy = (kind === "exhausted" ? outOfCredits : kind === "held" ? creditsHeld : lowBalanceBusy)[locale];
  return isOrgAdminRole(member.role)
    ? copy.admin(webMember ? "/billing" : new URL("/billing", authBaseURL()).href)
    : copy.member;
}
