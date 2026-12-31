import { db } from "@waka/db";
import { emailLocale } from "../../lib/locale";

export const QUIET_ACTIONS = { keep: "waka_quiet_keep", pause: "waka_quiet_pause" } as const;
export const oneLine = (title: string) => title.trim().replace(/\s+/g, " ");

const expired = {
  en: "This question has expired. No action is needed. To change the schedule, open Automations.",
  zh: "这条询问已失效，无需操作。如需调整，请打开自动任务。",
  "pt-BR": "Esta pergunta expirou. Não é preciso fazer nada. Para alterar a programação, abra Automações.",
  de: "Diese Frage ist abgelaufen. Sie müssen nichts tun. Den Zeitplan können Sie unter Automatisierungen ändern.",
};

/** Previously delivered Slack buttons must never change an automation. */
export async function answerQuietQuestion(member: { orgId: string; userId: string }, value: string) {
  let id: unknown;
  try {
    id = JSON.parse(value)?.id;
  } catch {
    return null;
  }
  if (typeof id !== "string" || !id) return null;
  const reminder = await db.query.reminder.findFirst({
    where: { id, organizationId: member.orgId, createdByUserId: member.userId },
    columns: { id: true }, with: { createdBy: { columns: { locale: true } } },
  });
  return reminder ? { notice: expired[emailLocale(reminder.createdBy?.locale)] } : null;
}
