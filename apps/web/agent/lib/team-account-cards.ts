import type { AccountKind } from "@waka/protocol/web-chat";
import { CONNECTED_ACCOUNT_COPY, disconnectOutcome, isAccountKind, type DisconnectStatus } from "../../lib/connected-account-copy";
import { emailLocale, type Locale } from "../../lib/locale";
import { cut } from "./skill-review-cards";
import { clickingAdmin } from "./skill-review-slack";
import { requestSlack, type slackWebhookPayload, type SlackWebhookConnection } from "./slack-webhook";

/** The Slack message that tells an admin about a connected ad or social account, and its Disconnect button. */

export const DISCONNECT_ACCOUNT_ACTION = "waka_account_disconnect";

const plain = (text: string, max = 3_000) => ({ type: "plain_text", text: cut(text, max - 1).text, emoji: false });
const message = (title: string, blocks: Record<string, unknown>[]) => ({
  text: title, mrkdwn: false, unfurl_links: false, unfurl_media: false, blocks: [{ type: "section", text: plain(title) }, ...blocks],
});

export function slackConnectedAccountCard(kind: AccountKind, id: string, title: string, locale: Locale) {
  const copy = CONNECTED_ACCOUNT_COPY[locale];
  return message(title, [
    { type: "context", elements: [plain(copy.body[kind])] },
    { type: "actions", elements: [{
      type: "button", action_id: DISCONNECT_ACCOUNT_ACTION, style: "danger", text: plain(copy.disconnect, 75),
      value: JSON.stringify({ kind, id, title: cut(title, 1_000).text }),
    }] },
  ]);
}

const outcomeCard = (title: string, outcome: string) => message(title, [{ type: "context", elements: [plain(outcome)] }]);

type Payload = NonNullable<ReturnType<typeof slackWebhookPayload>["payload"]>;

/** The button names an account and never grants access to it: who clicked and their role are read again here. */
export async function handleAccountAction(payload: Payload, connection: SlackWebhookConnection) {
  let target: { kind?: unknown; id?: unknown; title?: unknown };
  try { target = JSON.parse(payload.actions?.[0]?.value ?? "") ?? {}; } catch { return; }
  const { kind, id, title } = target;
  const channel = payload.channel?.id;
  const ts = payload.message?.ts;
  if (!isAccountKind(kind) || typeof id !== "string" || typeof title !== "string" || !channel?.startsWith("D")) return;
  const { botToken } = connection;
  let locale: Locale = "en";
  let status: DisconnectStatus = "failed";
  try {
    const person = await clickingAdmin(payload, connection);
    locale = emailLocale(person?.locale);
    const { disconnectTeamAccount } = await import("./team-account-connect");
    status = person ? await disconnectTeamAccount({ organizationId: person.organizationId, userId: person.userId }, kind, id) : "admin_required";
  } catch {
    console.warn("[accounts] Could not finish a disconnect from Slack");
  }
  const outcome = disconnectOutcome(status, CONNECTED_ACCOUNT_COPY[locale]);
  if (ts && (status === "disconnected" || status === "gone")) {
    const updated = await requestSlack({ botToken }, "chat.update", { channel, ts, ...outcomeCard(title, outcome) });
    if (updated.ok) return;
  }
  await requestSlack({ botToken }, "chat.postMessage", { channel, text: outcome });
}
