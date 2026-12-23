import { billingEnabled, db, readCreditBalance } from "@waka/db";
import { calls, parts, runs, type SessionView, type TurnSettledData } from "eve/events";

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

/** Credits ran out after the turn had already called the model, so the request is unfinished. */
const outOfCreditsUnfinished = {
  en: {
    admin: (url: string) => `Your team ran out of credits, so I stopped before finishing. Add credits in [Billing](${url}), then ask me to continue.`,
    member: "Your team ran out of credits, so I stopped before finishing. Ask an admin to top up, then ask me to continue.",
  },
  zh: {
    admin: (url: string) => `团队积分已用完，这个请求还没做完就停止了。请前往[账单](${url})充值，然后让我继续。`,
    member: "团队积分已用完，这个请求还没做完就停止了。请联系管理员充值，然后让我继续。",
  },
  "pt-BR": {
    admin: (url: string) => `Os créditos da sua equipe acabaram e eu parei antes de terminar. Adicione créditos em [Faturamento](${url}) e depois peça para eu continuar.`,
    member: "Os créditos da sua equipe acabaram e eu parei antes de terminar. Peça a um administrador para adicionar créditos e depois peça para eu continuar.",
  },
  de: {
    admin: (url: string) => `Das Guthaben des Teams ist aufgebraucht, deshalb habe ich vor dem Abschluss angehalten. Laden Sie in der [Abrechnung](${url}) Guthaben auf und bitten Sie mich dann, weiterzumachen.`,
    member: "Das Guthaben des Teams ist aufgebraucht, deshalb habe ich vor dem Abschluss angehalten. Bitten Sie einen Admin, Guthaben aufzuladen, und bitten Sie mich dann, weiterzumachen.",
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

type ChatMember = { orgId: string; memberId: string | null; userId: string | null };
type NoticeMember = { role: string; locale: string | null };

/** A person's Stop ends the call without a result. A cancelled result means that a hook stopped the browser agent. */
const browserStopped = (view: SessionView, turnId: string) =>
  calls(view, { turnId }).some(({ name, output }) => name === "use_browser" && record(output)?.status === "cancelled");

/**
 * Eve omits the cancelling hook from the delivery, so confirm an empty balance on any cancellation, or a competing
 * low-balance lease on one before the first model call or after the browser agent was stopped. `started` is for a caller
 * without a session view.
 */
export async function creditNotice(
  data: TurnSettledData,
  scope: ChatMember | null,
  options: { view?: SessionView; started?: boolean; webMember?: NoticeMember; sessionId?: string },
): Promise<string | null> {
  const { view, webMember, sessionId } = options;
  if (data.outcome !== "cancelled" || !billingEnabled() || !scope?.memberId || !scope.userId) return null;
  // The last model call can spend the final credits on a complete answer, which needs no notice.
  if (view && parts(view, { turnId: data.turnId }).some((part) => part.phase === "reply" && !part.interrupted)) return null;
  const started = options.started ?? Boolean(view && runs(view, { turnId: data.turnId }).length);
  const balance = await readCreditBalance(scope.orgId);
  let kind: "exhausted" | "low_balance_busy" | null = null;
  if (balance <= BigInt(0)) {
    kind = "exhausted";
  } else if (
    // Once the turn has started, the member may have stopped it themselves, so another turn's lease proves nothing
    // unless a hook stopped the browser agent.
    (!started || (view && browserStopped(view, data.turnId))) && balance <= LOW_BALANCE_LEASE_THRESHOLD_MICROS &&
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
  const copy = kind === "exhausted" ? (started ? outOfCreditsUnfinished : outOfCredits)[locale] : lowBalanceBusy[locale];
  return isOrgAdminRole(member.role)
    ? copy.admin(webMember ? "/billing" : new URL("/billing", authBaseURL()).href)
    : copy.member;
}
