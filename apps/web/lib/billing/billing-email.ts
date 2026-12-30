import { readCreditUsd, type CreditUsageAlert } from "@waka/db/credits";

import type { WorkSummary } from "../api/billing-usage";
import { appBaseURL } from "../auth/origin";
import { captureEntitlement } from "./entitlement-event";
import { balanceLine, leftHeading, workLine } from "./usage-alert-copy";
import { formatCredits } from "../credits";
import { emailSenderFromEnv } from "../email";
import { renderEmailHtml } from "../email-layout";
import { notifyTeamAdmins, teamAdminRecipients } from "../notification-emails";
import { withOrg } from "../org-link";
import { emailLocale, type Locale } from "../locale";

export const billingMessages = {
  en: {
    emptySubject: "Your Setall team is out of credits",
    remaining: (team: string, amount: string) => `${team} has ${amount} Setall credits remaining.`,
    billing: "View billing",
    limitSubjects: { 80: "80% of your automatic top-up budget used", 100: "Automatic top-up has reached its billing-period limit" },
    limitBodies: {
      80: (team: string) => `${team} has spent at least 80% of its automatic top-up limit this billing period.`,
      100: (team: string) => `The next pack would exceed the limit for ${team}. Automatic top-ups are paused until the next billing period unless you raise the limit.`,
    },
    reminderSubject: "Setall top-up reminder",
    reminderBody: (team: string) => `${team} is low on Setall credits. Pay the Pix invoice to add credits.`,
    renewalSubject: "Setall plan payment failed",
    renewalBody: (team: string) => `The renewal payment for ${team} failed. Pay the invoice within 7 days to keep your new plan credits.`,
    autoSubject: "Setall automatic top-up turned off",
    autoBody: (team: string) => `The automatic top-up for ${team} could not be charged and has been turned off.`,
    invoice: "Pay the Stripe invoice",
    askSubject: (name: string) => `${name} asks for more Setall credits`,
    askBody: (name: string, team: string) => `${name} asked an admin of ${team} to add Setall credits.`,
    reason: (team: string) => `You received this because you are an admin of ${team}.`,
  },
  zh: {
    emptySubject: "你的团队已用完 Setall 积分",
    remaining: (team: string, amount: string) => `${team} 的 Setall 积分还剩 ${amount}。`,
    billing: "查看积分",
    limitSubjects: { 80: "自动充值预算已用到 80%", 100: "自动充值已达本账单周期上限" },
    limitBodies: {
      80: (team: string) => `${team} 本账单周期的自动充值支出已达到预算的 80% 或以上。`,
      100: (team: string) => `${team} 再买一个积分包就会超出上限。自动充值暂停至下个账单周期，你也可以调高上限。`,
    },
    reminderSubject: "Setall 充值提醒",
    reminderBody: (team: string) => `${team} 的 Setall 积分即将用完。请支付 Pix 发票充值。`,
    renewalSubject: "Setall 套餐续费失败",
    renewalBody: (team: string) => `${team} 的套餐续费失败。请在 7 天内支付发票以保留本期套餐积分。`,
    autoSubject: "Setall 自动充值已关闭",
    autoBody: (team: string) => `${team} 的自动充值扣款失败，自动充值已关闭。`,
    invoice: "支付 Stripe 发票",
    askSubject: (name: string) => `${name} 请你补充 Setall 积分`,
    askBody: (name: string, team: string) => `${name} 请 ${team} 的管理员补充 Setall 积分。`,
    reason: (team: string) => `你收到这封邮件，是因为你是 ${team} 的管理员。`,
  },
  "pt-BR": {
    emptySubject: "Sua equipe está sem créditos Setall",
    remaining: (team: string, amount: string) => `${team} tem ${amount} créditos Setall restantes.`,
    billing: "Ver cobrança",
    limitSubjects: { 80: "80% do orçamento de recargas automáticas utilizado", 100: "Limite de recargas automáticas atingido neste período" },
    limitBodies: {
      80: (team: string) => `A equipe ${team} já usou pelo menos 80% do limite de recargas automáticas deste período de cobrança.`,
      100: (team: string) => `O próximo pacote ultrapassaria o limite de ${team}. As recargas automáticas ficam pausadas até o próximo período, a menos que você aumente o limite.`,
    },
    reminderSubject: "Lembrete de recarga do Setall",
    reminderBody: (team: string) => `Os créditos Setall de ${team} estão acabando. Pague a fatura via Pix para adicionar créditos.`,
    renewalSubject: "Falha no pagamento do plano do Setall",
    renewalBody: (team: string) => `A renovação do plano de ${team} falhou. Pague a fatura em até 7 dias para manter os créditos do novo período.`,
    autoSubject: "Recarga automática do Setall desativada",
    autoBody: (team: string) => `O pagamento da recarga automática de ${team} falhou e a recarga automática foi desativada.`,
    invoice: "Pagar a fatura da Stripe",
    askSubject: (name: string) => `${name} pediu mais créditos Setall`,
    askBody: (name: string, team: string) => `${name} pediu a um administrador de ${team} para adicionar créditos Setall.`,
    reason: (team: string) => `Você recebeu este e-mail porque é administrador de ${team}.`,
  },
  de: {
    emptySubject: "Ihrem Setall-Team ist das Guthaben ausgegangen",
    remaining: (team: string, amount: string) => `${team} hat noch ${amount} Setall-Credits.`,
    billing: "Abrechnung ansehen",
    limitSubjects: { 80: "80 % des Budgets für automatisches Aufladen verbraucht", 100: "Automatisches Aufladen hat das Limit des Abrechnungszeitraums erreicht" },
    limitBodies: {
      80: (team: string) => `${team} hat in diesem Abrechnungszeitraum mindestens 80 % des Limits für automatisches Aufladen ausgegeben.`,
      100: (team: string) => `Das nächste Paket würde das Limit von ${team} überschreiten. Automatisches Aufladen ist bis zum nächsten Abrechnungszeitraum pausiert, sofern Sie das Limit nicht erhöhen.`,
    },
    reminderSubject: "Setall-Erinnerung zum Aufladen",
    reminderBody: (team: string) => `${team} hat nur noch wenig Setall-Guthaben. Bezahlen Sie die Pix-Rechnung, um Guthaben aufzuladen.`,
    renewalSubject: "Zahlung für den Setall-Tarif fehlgeschlagen",
    renewalBody: (team: string) => `Die Verlängerungszahlung für ${team} ist fehlgeschlagen. Bezahlen Sie die Rechnung innerhalb von 7 Tagen, um Ihre neuen Tarif-Credits für diesen Abrechnungszeitraum zu behalten.`,
    autoSubject: "Automatisches Aufladen bei Setall ausgeschaltet",
    autoBody: (team: string) => `Die Abbuchung für das automatische Aufladen von ${team} ist fehlgeschlagen. Das automatische Aufladen wurde ausgeschaltet.`,
    invoice: "Stripe-Rechnung bezahlen",
    askSubject: (name: string) => `${name} bittet um weiteres Setall-Guthaben`,
    askBody: (name: string, team: string) => `${name} hat einen Admin von ${team} gebeten, Setall-Guthaben aufzuladen.`,
    reason: (team: string) => `Sie erhalten diese E-Mail, weil Sie Admin von ${team} sind.`,
  },
} as const;

/** Billing emails use their subject as the heading, a line or two of detail and a button. */
function billingHtml(locale: Locale, subject: string, paragraphs: string[], action: { label: string; url: string }, reason: string) {
  return renderEmailHtml({
    locale, subject, preheader: paragraphs[0], title: [subject], paragraphs, action, reason,
  });
}

const billingAdminRecipients = teamAdminRecipients;

type UsageNotice = CreditUsageAlert & { runOutAt?: string | null; work?: WorkSummary | null };

export async function emailBillingAdmins(
  organizationId: string, notice: UsageNotice | { limitLevel: 80 | 100 } | { invoiceUrl: string; kind?: "automatic" | "reminder" | "renewal" },
  recipients?: Awaited<ReturnType<typeof teamAdminRecipients>>,
) {
  const send = await emailSenderFromEnv();
  if (!send) return;
  const org = recipients ?? await billingAdminRecipients(organizationId);
  if (!org) return;
  await Promise.all(org.recipients.map(async (user) => {
    const locale = emailLocale(user.locale);
    const copy = billingMessages[locale];
    const { subject, line, url, label } = "invoiceUrl" in notice ? {
      subject: notice.kind === "reminder" ? copy.reminderSubject : notice.kind === "renewal" ? copy.renewalSubject : copy.autoSubject,
      line: (notice.kind === "reminder" ? copy.reminderBody : notice.kind === "renewal" ? copy.renewalBody : copy.autoBody)(org.name),
      url: notice.invoiceUrl,
      label: copy.invoice,
    } : {
      subject: "limitLevel" in notice ? copy.limitSubjects[notice.limitLevel] : notice.level === 100 ? copy.emptySubject : leftHeading(notice, locale),
      // An automatic top-up may still refill an empty balance, so the email does not say that work has paused.
      line: "limitLevel" in notice ? copy.limitBodies[notice.limitLevel](org.name)
        : notice.level === 100 ? copy.remaining(org.name, formatCredits(notice.remainingMicros, locale, readCreditUsd()))
          : balanceLine(notice.remainingMicros, notice.runOutAt, locale),
      url: new URL(withOrg("/billing", organizationId), appBaseURL()).href,
      label: copy.billing,
    };
    const paragraphs = [...("level" in notice && notice.work ? [workLine(notice.work, locale)] : []), line];
    try {
      await send({
        to: user.email, subject, text: [...paragraphs, `${label}: ${url}`, copy.reason(org.name)].join("\n\n"),
        html: billingHtml(locale, subject, paragraphs, { label, url }, copy.reason(org.name)),
      });
    } catch {
      console.error("[billing] Failed to send billing email", organizationId);
    }
  }));
}

/**
 * A member's request for more credits, sent to up to five of the team's earliest verified admins. Returns how many
 * admins it was sent to and the name (or email) of each admin that received it, or null without email.
 */
export async function emailCreditRequest(organizationId: string, requester: string): Promise<{ recipients: number; admins: string[] } | null> {
  const send = await emailSenderFromEnv();
  if (!send) return null;
  const org = await billingAdminRecipients(organizationId);
  if (!org) return { recipients: 0, admins: [] };
  const url = new URL(withOrg("/billing", organizationId), appBaseURL()).href;
  const sent = await Promise.all(org.recipients.map(async (user) => {
    const locale = emailLocale(user.locale);
    const copy = billingMessages[locale];
    const line = copy.askBody(requester, org.name);
    const subject = copy.askSubject(requester);
    try {
      await send({
        to: user.email, subject, text: `${line}\n\n${copy.billing}: ${url}`,
        html: billingHtml(locale, subject, [line], { label: copy.billing, url }, copy.reason(org.name)),
      });
      return user.name.trim() || user.email;
    } catch {
      console.error("[billing] Failed to send a credit request", organizationId);
      return null;
    }
  }));
  return { recipients: org.recipients.length, admins: sent.filter((name): name is string => name !== null) };
}

/** Tell admins that a paid plan or top-up invoice added credits. */
export async function notifyCreditsAdded(organizationId: string, micros: bigint, source: "plan" | "top_up", paidAt?: number | null) {
  captureEntitlement(organizationId, source, paidAt);
  await notifyTeamAdmins(organizationId, (team, locale) => ({
    kind: "credits_added", organizationId, team, source, credits: formatCredits(micros, locale, readCreditUsd()),
  }));
}
