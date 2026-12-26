import { db, readParts, scheduledTriggerOf, parseWebThreadId } from "@waka/db";
import type { Delivery } from "eve/sessions";

import { authBaseURL } from "../../lib/auth/origin";
import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { emailSenderFromEnv } from "../../lib/email";
import { renderEmailHtml } from "../../lib/email-layout";
import { conversationPath } from "../../lib/jobs";
import { sendNotice } from "../../lib/notification-emails";
import { withOrg } from "../../lib/org-link";
import { isLocale, type Locale } from "../../lib/locale";
import { AUTOMATION_HEADING } from "@waka/protocol/web-chat";
import { scheduledRecipient } from "./scheduled-recipient";
import { sessionIdentity, type SessionIdentity } from "./identity";
import { failScheduledRun, finishScheduledRun, recordScheduledOutcome, scheduledDeliveryParts, unfinishedRunLink, type DeliveredFile, type RunLink } from "./scheduled-result";

const COPY = {
  en: {
    subject: (title: string) => `Your automation “${title}” has a new result`,
    link: "Open Web chat",
    summary: "Summary",
    unverified: "I couldn’t verify everything this automation asked me to check.",
    title: (title: string) => [{ accent: title }, " has a new result"],
    reason: "You received this because you created this automation.",
  },
  zh: {
    subject: (title: string) => `你的自动任务「${title}」有新结果`,
    link: "打开网页聊天",
    summary: "结果摘要",
    unverified: "这次任务有些内容我没能核实。",
    title: (title: string) => [{ accent: `「${title}」` }, "有新结果"],
    reason: "你收到这封邮件，是因为这个自动任务是你创建的。",
  },
  "pt-BR": {
    subject: (title: string) => `Sua automação “${title}” tem um novo resultado`,
    link: "Abrir chat na web",
    summary: "Resumo",
    unverified: "Não consegui verificar tudo o que a automação pediu.",
    title: (title: string) => [{ accent: title }, " tem um novo resultado"],
    reason: "Você recebeu este e-mail porque criou esta automação.",
  },
  de: {
    subject: (title: string) => `Ihre Automatisierung „${title}“ hat ein neues Ergebnis`,
    link: "Web-Chat öffnen",
    summary: "Zusammenfassung",
    unverified: "Ich konnte nicht alles prüfen, was diese Automatisierung verlangte.",
    title: (title: string) => [{ accent: title }, " hat ein neues Ergebnis"],
    reason: "Sie erhalten diese E-Mail, weil Sie diese Automatisierung erstellt haben.",
  },
} satisfies Record<Locale, unknown>;

const SUMMARY_CHARS = 400;

/** The start of a result as plain text for the email: Markdown marks removed, cut at a word near 400 characters. */
export function resultSummary(markdown: string): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+\.[ \t]+)/gm, "")
    .replace(/\*\*|~~|`/g, "")
    // Only paired emphasis marks: file_name_v2.csv and 3 * 4 stay as written.
    .replace(/(^|[^\p{L}\p{N}_])(__?)(?=\S)([^\n]+?)(?<=\S)\2(?![\p{L}\p{N}_])/gu, "$1$3")
    .replace(/(^|[^\p{L}\p{N}*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, "$1$2")
    .replace(/^[ \t]*\|?[-:| ]+\|?[ \t]*$/gm, "")
    .replace(/\|/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (plain.length <= SUMMARY_CHARS) return plain;
  const cut = plain.slice(0, SUMMARY_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.lastIndexOf(" ");
  return `${(space > SUMMARY_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export async function verifyWebScheduledRun(identity: SessionIdentity, segmentId: string, threadId: string) {
  const segment = await scheduledRecipient(identity.orgId, segmentId);
  const userId = segment?.turn.createdByUserId;
  if (!userId || segment.chat.platform !== "web" || segment.chat.channelId !== threadId ||
      parseWebThreadId(threadId)?.memberId !== segment.chat.threadRootId ||
      (identity.userId !== null && identity.userId !== userId) ||
      (identity.memberId !== null && identity.memberId !== segment.chat.threadRootId)) {
    throw new Error("web_member_unavailable");
  }
  const member = await db.query.member
    .findFirst({
      where: { id: segment.chat.threadRootId, organizationId: identity.orgId, userId },
      columns: {},
      with: { user: { columns: { email: true, locale: true } } },
    })
    .then((row) => row ?? null);
  if (!member) throw new Error("web_member_unavailable");
  return { segment, user: member.user };
}

export async function settleWebScheduledRun(
  auth: { attributes: Record<string, unknown> },
  error: string | null,
  text: string,
  append: (message: { id: string; threadId: string; heading?: string; text: string; link?: RunLink | null }) => Promise<unknown>,
  files: readonly DeliveredFile[] = [],
) {
  const { scheduledSegmentId: segmentId, webThreadId: threadId } = auth.attributes;
  if (typeof segmentId !== "string" || typeof threadId !== "string") return;
  const notifyFailure = (reason: string, unsent?: string) => failScheduledRun(segmentId, reason, async (_text, { message, link }) => {
    const identity = sessionIdentity({ current: auth });
    const { segment, user } = await verifyWebScheduledRun(identity, segmentId, threadId);
    const task = scheduledTriggerOf(readParts(segment.turn.parts))?.title.replace(/\s+/g, " ");
    // The unsent result keeps its message ID, so sending it again never repeats a write that did reach the history.
    await append({ id: unsent ? segmentId + "-notice" : segmentId, threadId, text: message, link });
    // Web chat is only seen when opened, so the creator also gets the failure by email.
    if (task) await sendNotice(user, { kind: "task_failed", organizationId: identity.orgId, task, detail: [message, link?.hint].filter(Boolean).join(" "), path: link?.path ?? "/reminders" });
  }, unsent);
  if (error) {
    await notifyFailure(error);
    return;
  }
  await recordScheduledOutcome(segmentId, undefined, !!text.trim());
  let notice: { orgId: string; to: string; subject: string; locale: Locale; title: string; run: RunLink | null };
  try {
    const identity = sessionIdentity({ current: auth });
    const { segment, user } = await verifyWebScheduledRun(identity, segmentId, threadId);
    if (segment.status !== "unknown") return;
    const trigger = scheduledTriggerOf(readParts(segment.turn.parts));
    if (!trigger) throw new Error("Scheduled trigger missing");
    const title = trigger.title.replace(/\s+/g, " ");
    const locale = isLocale(user.locale) ? user.locale : "en";
    const copy = COPY[locale];
    if (!text.trim()) {
      if (trigger.taskOutcome !== "partial" && trigger.taskOutcome !== "blocked") {
        await finishScheduledRun(segmentId, null);
        return;
      }
      text = copy.unverified;
    }
    const run = await unfinishedRunLink(segmentId);
    await append({ id: segmentId, threadId, heading: AUTOMATION_HEADING[locale](title), text, link: run });
    notice = { orgId: identity.orgId, to: user.email, subject: copy.subject(title), locale, title, run };
  } catch (error) {
    if (error instanceof Error && error.message === "web_member_unavailable") {
      await finishScheduledRun(segmentId, error.message);
    } else {
      await notifyFailure("web_send_failed", text);
    }
    return;
  }

  // The run history derives delivery status from its confirmed post_message part.
  const settled = await finishScheduledRun(segmentId, null, scheduledDeliveryParts(segmentId, text, files));
  if (!settled.count || isPlaceholderEmail(notice.to)) return;
  try {
    const send = await emailSenderFromEnv();
    if (!send) return;
    const action = { label: notice.run?.label ?? COPY[notice.locale].link, url: new URL(withOrg(notice.run?.path ?? conversationPath(threadId), notice.orgId), authBaseURL()).href };
    const summary = resultSummary(text);
    await send({
      to: notice.to,
      subject: notice.subject,
      text: [notice.subject, summary, notice.run?.hint, `${action.label}: ${action.url}`].filter(Boolean).join("\n\n"),
      html: renderEmailHtml({
        locale: notice.locale,
        subject: notice.subject,
        title: COPY[notice.locale].title(notice.title),
        paragraphs: notice.run?.hint ? [notice.run.hint] : [],
        quote: summary ? { label: COPY[notice.locale].summary, text: summary } : undefined,
        action,
        reason: COPY[notice.locale].reason,
      }),
    });
  } catch {
    console.warn("Could not email web scheduled result", { segmentId });
  }
}

/**
 * Filters a Delivery stream down to events belonging to the turn that consumed this delivery
 * (plus session-level `session.ended`). Prevents an earlier running turn (such as a personal
 * scheduled run or another browser tab) from leaking its reply into a queued web message.
 */
export async function* deliveryTurnEvents(delivery: Pick<Delivery, "deliveryId" | "stream">) {
  let turnId: string | undefined;
  let withdrawal: import("eve/events").InteractionSettled | undefined;
  for await (const event of delivery.stream()) {
    if (!turnId && event.type === "interaction.settled" && event.data.outcome === "withdrawn") withdrawal = event;
    if (event.type === "delivery.consumed" && event.data.deliveryId === delivery.deliveryId) {
      turnId = event.data.turnId;
      if (withdrawal?.scope?.turnId === turnId) yield withdrawal;
      continue;
    }
    if (event.type === "session.ended") {
      yield event;
      continue;
    }
    if (!turnId) continue;
    const eventTurnId = event.type === "turn.settled" ? event.data.turnId : event.scope?.turnId;
    // Follow-up content.delta chunks omit scope/kind and are gated by partId in replyText.
    if (event.type === "content.delta" && eventTurnId === undefined) {
      yield event;
      continue;
    }
    if (eventTurnId !== turnId) continue;
    yield event;
  }
}
