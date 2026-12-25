import { db, openChannelSecret, sealChannelSecret } from "@waka/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { slackLoginEnabled } from "../../lib/auth/slack";
import { CLICKED_LINK_TTL_MS, connectLinkUrl, openConnectLink, type ConnectLink, type ConnectScope, type SlackClick } from "../../lib/connect-link";
import { SERVICE_ID_RE } from "../../lib/connector-connect-mode";
import type { Locale } from "../../lib/locale";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { readSlackRoom, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { slackTeamLocale } from "./slack-follow";
import { resolveSlackMember } from "./slack-member";
import {
  consumeSlackSignInResponseUrl, deliverSlackSignInResponseUrl, SLACK_SIGN_IN_PAGE_ACTION_ID, storeSlackSignInSettled, type SlackSignInCardPayload,
} from "./slack-sign-in";
import { fetchSlack, requestSlack, type SlackWebhookConnection } from "./slack-webhook";

/**
 * Connecting an account from a button in Slack. A posted button holds no link, so it still works days later. Pressing it
 * creates a link for the person who pressed it, shown only to them, and the result is posted back to Slack.
 *
 * Two buttons use this: `slackConnectButton`, which anyone on the team can press for their own account, and the sign-in
 * card of a waiting chat turn, which works only for the person who asked.
 */

export const SLACK_CONNECT_ACTION_ID = "waka_connect:start";

const OFFER_PREFIX = "slack-connect-offer";
const NEW_ACCOUNT_PREFIX = "slack-connect-new-account";
/** How long a sign-in card can still be pressed. The card is replaced sooner when its turn ends. */
const OFFER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The error a waiting turn gets when the account now belongs to the person's new web account. The model reads it. */
export const NEW_ACCOUNT_ERROR = "connected_to_new_web_account_ask_user_to_resend";

const COPY: Record<Locale, {
  connect: (service: string) => string;
  open: string;
  link: (service: string) => string;
  refused: string;
  external: string;
  unverified: string;
  notYours: string;
  ended: string;
  accountRequired: string;
  unavailable: string;
  connected: (service: string) => string;
  failed: (service: string) => string;
  retry: string;
  access: Record<ConnectScope, string>;
  resend: string;
  shared: Record<"team" | "teamDirect" | "personal", (who: string, service: string) => string>;
}> = {
  en: {
    connect: (s) => `Connect ${s}`,
    open: "Open sign-in page",
    link: (s) => `Open the page to connect ${s}. The link works once, only for you, for 15 minutes. Press Connect again for a new one.`,
    refused: "Only full members of this Slack workspace who are on the Waka team can connect an account.",
    external: "Accounts can't be connected from a channel shared with another organization. Use a channel with only your team, or message me directly.",
    unverified: "I couldn't verify this with Slack. Press Connect again in a moment.",
    notYours: "Only the person who asked can use this button. Ask me yourself to connect your own account.",
    ended: "This request has ended. Ask me again to connect the account.",
    accountRequired: "Connecting needs a Waka web account. Ask a team admin to invite the email address of your Slack account, then press Connect again.",
    unavailable: "I can't create a sign-in link right now. Try again later.",
    connected: (s) => `${s} connected`,
    failed: (s) => `Couldn't connect ${s}`,
    retry: "The sign-in was cancelled or didn't finish. Press Connect to try again.",
    access: {
      team: "Everyone on the team can use this account through Waka and see its data. You can change this in Integrations.",
      personal: "Only you can use this account and see its data. You can change this in Integrations.",
    },
    resend: "Send me your request again and I'll use it.",
    shared: {
      team: (who, s) => `${who} connected ${s} for the whole team. Everyone on the team can ask Waka about its data.`,
      teamDirect: (who, s) => `${who} connected ${s} for the whole team. Everyone on the team can ask Waka about its data in a direct message.`,
      personal: (who, s) => `${who} connected ${s}. Only ${who} can use it and see its data.`,
    },
  },
  zh: {
    connect: (s) => `连接 ${s}`,
    open: "打开登录页",
    link: (s) => `打开页面连接 ${s}。链接只供你本人使用一次，15 分钟内有效。过期后再点一次「连接」即可。`,
    refused: "只有这个 Slack 工作区的正式成员，并且在 Waka 团队里，才能连接账号。",
    external: "不能在与其他组织共享的频道里连接账号。请在只有自己团队的频道操作，或直接私信我。",
    unverified: "暂时无法向 Slack 确认身份，请稍后再点一次「连接」。",
    notYours: "这个按钮只供提出请求的人使用。想连接你自己的账号，直接跟我说就行。",
    ended: "这个请求已经结束。需要连接时再跟我说一次。",
    accountRequired: "连接账号需要 Waka 网页账号。请让团队管理员邀请你在 Slack 使用的邮箱，然后再点一次「连接」。",
    unavailable: "暂时无法生成登录链接，请稍后再试。",
    connected: (s) => `${s} 已连接`,
    failed: (s) => `没能连上 ${s}`,
    retry: "登录被取消或没有完成。点「连接」可以再试一次。",
    access: {
      team: "团队所有成员都能通过 Waka 使用这个账号，看到里面的数据。你可以在「集成」页更改。",
      personal: "只有你能使用这个账号，看到里面的数据。你可以在「集成」页更改。",
    },
    resend: "把刚才的请求再发一次，我就会用上它。",
    shared: {
      team: (who, s) => `${who} 为全团队连接了 ${s}。团队所有成员都可以向 Waka 查询里面的数据。`,
      teamDirect: (who, s) => `${who} 为全团队连接了 ${s}。团队所有成员都可以私信 Waka 查询里面的数据。`,
      personal: (who, s) => `${who} 连接了 ${s}，仅 ${who} 本人可以使用和查看数据。`,
    },
  },
  "pt-BR": {
    connect: (s) => `Conectar ${s}`,
    open: "Abrir página de login",
    link: (s) => `Abra a página para conectar ${s}. O link funciona uma vez, só para você, por 15 minutos. Clique em Conectar de novo para receber outro.`,
    refused: "Só membros plenos deste workspace do Slack que estão na equipe da Waka podem conectar uma conta.",
    external: "Não é possível conectar contas em um canal compartilhado com outra organização. Use um canal só da sua equipe ou me envie uma mensagem direta.",
    unverified: "Não consegui confirmar isso com o Slack. Clique em Conectar de novo daqui a pouco.",
    notYours: "Só quem fez o pedido pode usar este botão. Para conectar sua própria conta, é só me pedir.",
    ended: "Este pedido terminou. Peça de novo para conectar a conta.",
    accountRequired: "Para conectar, é preciso ter uma conta web da Waka. Peça a um administrador da equipe que convide o e-mail da sua conta do Slack e clique em Conectar de novo.",
    unavailable: "Não consigo criar um link de login agora. Tente mais tarde.",
    connected: (s) => `${s} conectado`,
    failed: (s) => `Não foi possível conectar ${s}`,
    retry: "O login foi cancelado ou não terminou. Clique em Conectar para tentar de novo.",
    access: {
      team: "Todos na equipe podem usar esta conta pela Waka e ver os dados dela. Você pode mudar isso em Integrações.",
      personal: "Só você pode usar esta conta e ver os dados dela. Você pode mudar isso em Integrações.",
    },
    resend: "Envie seu pedido de novo e eu uso esta conta.",
    shared: {
      team: (who, s) => `${who} conectou ${s} para toda a equipe. Todos na equipe podem perguntar à Waka sobre os dados.`,
      teamDirect: (who, s) => `${who} conectou ${s} para toda a equipe. Todos na equipe podem perguntar à Waka sobre os dados por mensagem direta.`,
      personal: (who, s) => `${who} conectou ${s}. Só ${who} pode usar a conta e ver os dados.`,
    },
  },
  de: {
    connect: (s) => `${s} verbinden`,
    open: "Anmeldeseite öffnen",
    link: (s) => `Öffnen Sie die Seite, um ${s} zu verbinden. Der Link funktioniert einmal, nur für Sie und 15 Minuten lang. Mit einem weiteren Klick auf „Verbinden“ erhalten Sie einen neuen.`,
    refused: "Nur vollwertige Mitglieder dieses Slack-Workspace, die zum Waka-Team gehören, können ein Konto verbinden.",
    external: "In einem Kanal, der mit einer anderen Organisation geteilt wird, lassen sich keine Konten verbinden. Nutzen Sie einen Kanal nur für Ihr Team oder schreiben Sie mir direkt.",
    unverified: "Ich konnte das bei Slack nicht bestätigen. Klicken Sie gleich noch einmal auf „Verbinden“.",
    notYours: "Nur wer gefragt hat, kann diese Schaltfläche nutzen. Bitten Sie mich selbst, Ihr eigenes Konto zu verbinden.",
    ended: "Diese Anfrage ist beendet. Bitten Sie mich erneut, das Konto zu verbinden.",
    accountRequired: "Zum Verbinden brauchen Sie ein Waka-Webkonto. Bitten Sie einen Teamadmin, die E-Mail-Adresse Ihres Slack-Kontos einzuladen, und klicken Sie dann erneut auf „Verbinden“.",
    unavailable: "Ich kann gerade keinen Anmeldelink erstellen. Versuchen Sie es später noch einmal.",
    connected: (s) => `${s} verbunden`,
    failed: (s) => `${s} konnte nicht verbunden werden`,
    retry: "Die Anmeldung wurde abgebrochen oder nicht abgeschlossen. Klicken Sie auf „Verbinden“, um es erneut zu versuchen.",
    access: {
      team: "Alle im Team können dieses Konto über Waka nutzen und seine Daten sehen. Sie können das unter „Integrationen“ ändern.",
      personal: "Nur Sie können dieses Konto nutzen und seine Daten sehen. Sie können das unter „Integrationen“ ändern.",
    },
    resend: "Senden Sie mir Ihre Anfrage noch einmal, dann nutze ich es.",
    shared: {
      team: (who, s) => `${who} hat ${s} für das ganze Team verbunden. Alle im Team können Waka nach den Daten fragen.`,
      teamDirect: (who, s) => `${who} hat ${s} für das ganze Team verbunden. Alle im Team können Waka per Direktnachricht nach den Daten fragen.`,
      personal: (who, s) => `${who} hat ${s} verbunden. Nur ${who} kann es nutzen und die Daten sehen.`,
    },
  },
};

function escapeMrkdwn(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const plain = (text: string) => ({ type: "plain_text", text: text.length <= 75 ? text : `${text.slice(0, 74)}…` });
const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });

/** What a posted button asks for. It names the service only: who connects is decided by who presses it. */
function readConnectValue(value: string | undefined): { service: string; name: string } | null {
  try {
    const { service, name } = JSON.parse(value ?? "") as Record<string, unknown>;
    return typeof service === "string" && SERVICE_ID_RE.test(service) ? { service, name: typeof name === "string" && name ? name : service } : null;
  } catch {
    return null;
  }
}

/**
 * A Connect button for any message Waka posts, such as an introduction to a channel. Everyone who presses it connects
 * their own account and picks on the page whether only they or the whole team can use it.
 */
export function slackConnectButton({ service, serviceName, locale }: { service: string; serviceName: string; locale: Locale }) {
  if (!SERVICE_ID_RE.test(service)) throw new Error("Invalid connector service.");
  return {
    type: "button", action_id: SLACK_CONNECT_ACTION_ID, style: "primary",
    text: plain(COPY[locale].connect(serviceName)), value: JSON.stringify({ service, name: serviceName.slice(0, 80) }),
  };
}

/** What a sign-in card asks for, kept on the server because it holds the callback that resumes the turn. */
type ConnectOffer = Pick<ConnectLink, "orgId" | "userId" | "memberId" | "service" | "scope" | "chooseScope" | "connectionId" | "callbackUrl"> & {
  slackUserId: string;
  serviceName: string;
};

async function putState(prefix: string, key: string, value: string, ttlMs: number) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${prefix} AND expires_at <= now()`);
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${prefix}, ${key}, ${value}, ${new Date(Date.now() + ttlMs).toISOString()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
}

async function takeState(prefix: string, key: string): Promise<boolean> {
  const rows = await db.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${prefix} AND cache_key = ${key} RETURNING 1
  `, "objects");
  return rows.length > 0;
}

/** Keep what a sign-in card is for, so that pressing it can create a link. False when the URL is not a connector's sign-in link. */
export async function saveSlackConnectOffer(interactionId: string, url: string, slackUserId: string, serviceName: string): Promise<boolean> {
  const token = URL.canParse(url) ? /^\/connect\/([^/]+)$/.exec(new URL(url).pathname)?.[1] : undefined;
  const link = token ? openConnectLink(token) : null;
  if (!link || link.kind === "channel" || !link.callbackUrl) return false;
  const { orgId, userId, memberId, service, scope, chooseScope, connectionId, callbackUrl } = link;
  const offer: ConnectOffer = { orgId, userId, memberId, service, scope, chooseScope, connectionId, callbackUrl, slackUserId, serviceName };
  await putState(OFFER_PREFIX, interactionId, sealChannelSecret(JSON.stringify(offer)), OFFER_TTL_MS);
  return true;
}

async function readOffer(interactionId: string): Promise<ConnectOffer | null> {
  const rows = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${OFFER_PREFIX} AND cache_key = ${interactionId} AND expires_at > now()
  `, "objects");
  return rows[0] ? JSON.parse(openChannelSecret(rows[0].value)) as ConnectOffer : null;
}

/** The turn ended: its card connects nothing any more. */
export async function dropSlackConnectOffer(interactionId: string): Promise<void> {
  await takeState(OFFER_PREFIX, interactionId);
}

/** Whether the turn of this sign-in card was told to stop because the account went to the person's new web account. */
export function takeNewAccountSignIn(interactionId: string): Promise<boolean> {
  return takeState(NEW_ACCOUNT_PREFIX, interactionId);
}

type ClickOutcome = "link_sent" | "sender_refused" | "external_room" | "unverified" | "not_requester" | "ended" | "account_required" | "unavailable";

/**
 * Someone pressed Connect. Slack signed the request, so the user ID is theirs. Slack is asked again now whether they are
 * a full member of the workspace: guests and people from other organizations never get a link.
 */
export async function handleSlackConnectClick(
  app: SlackWebhookConnection,
  click: { userId: string; teamId: string | undefined; channelId: string; messageTs?: string; threadTs?: string },
  source: { value: string | undefined } | { interactionId: string },
): Promise<void> {
  const card = "interactionId" in source;
  const wanted = card ? null : readConnectValue(source.value);
  if (click.teamId !== app.slackTeamId || (!card && !wanted)) return;
  const locale = await slackTeamLocale(app.organizationId);
  const t = COPY[locale];
  let member: Awaited<ReturnType<typeof resolveSlackMember>> = null;
  const answer = async (outcome: ClickOutcome, text: string, blocks?: Record<string, unknown>[]) => {
    // Slack does not show a private notice in a thread that has no replies yet, so only an existing thread is named.
    await requestSlack(app, "chat.postEphemeral", {
      channel: click.channelId, user: click.userId, text, ...(blocks && { blocks }), ...(click.threadTs && { thread_ts: click.threadTs }),
    });
    captureProductEvent("waka_slack_connect_clicked", { orgId: app.organizationId, ...(member && { userId: member.userId }), source: "slack" },
      { surface: card ? "sign_in_card" : "connect_button", outcome });
  };

  const offer = card ? await readOffer(source.interactionId) : null;
  if (card && offer?.orgId !== app.organizationId) return answer("ended", t.ended);
  if (offer && offer.slackUserId !== click.userId) return answer("not_requester", t.notYours);

  if (!click.channelId.startsWith("D")) {
    const { audience } = await readSlackRoom(app.botToken, click.channelId, AbortSignal.timeout(SLACK_VERIFICATION_MS));
    if (audience === "external") return answer("external_room", t.external);
    if (audience === "unknown") return answer("unverified", t.unverified);
  }
  try {
    member = await resolveSlackMember(click.userId, click.teamId, true, true, AbortSignal.timeout(SLACK_VERIFICATION_MS));
  } catch {
    return answer("unverified", t.unverified);
  }
  if (member?.orgId !== app.organizationId) return answer("sender_refused", t.refused);
  // The link opens only in a browser signed in as this person. Someone known only from Slack gets an account by signing in with Slack.
  const user = await db.query.user.findFirst({ where: { id: member.userId }, columns: { email: true } });
  if ((!user || isPlaceholderEmail(user.email)) && !slackLoginEnabled(process.env)) return answer("account_required", t.accountRequired);

  const nonce = randomUUID();
  const threadTs = click.threadTs ?? click.messageTs;
  const url = connectLinkUrl({
    orgId: app.organizationId,
    ...(offer
      ? {
        userId: offer.userId, memberId: offer.memberId, service: offer.service, scope: offer.scope, callbackUrl: offer.callbackUrl,
        ...(offer.chooseScope && { chooseScope: true }), ...(offer.connectionId && { connectionId: offer.connectionId }),
      }
      : { userId: member.userId, memberId: member.memberId, service: wanted!.service, scope: "personal" as const, chooseScope: true, memberTeam: true }),
    nonce,
    slack: {
      installationId: app.id, teamId: app.slackTeamId, userId: click.userId, channelId: click.channelId, locale,
      ...(threadTs && { threadTs }), ...(card && { interactionId: source.interactionId }),
    },
    expiresAt: Date.now() + CLICKED_LINK_TTL_MS,
  });
  if (!url) return answer("unavailable", t.unavailable);
  const text = t.link(offer?.serviceName ?? wanted!.name);
  await answer("link_sent", text, [
    section(escapeMrkdwn(text)),
    { type: "actions", elements: [{ type: "button", action_id: SLACK_SIGN_IN_PAGE_ACTION_ID, style: "primary", text: plain(t.open), url, value: nonce }] },
  ]);
}

/**
 * The team member a clicked link is for, asked of Slack again each time the link is read, or null when they no longer
 * qualify. Someone who signed in with Slack after pressing Connect resolves to the account they just got.
 */
export async function slackLinkMember({ slack, orgId }: ConnectLink): Promise<{ userId: string; memberId: string } | null> {
  if (!slack) return null;
  const app = await slackConnectionForTeam(slack.teamId, true);
  if (app?.id !== slack.installationId || app.organizationId !== orgId) return null;
  const member = await resolveSlackMember(slack.userId, slack.teamId, false, true, AbortSignal.timeout(SLACK_VERIFICATION_MS)).catch(() => null);
  return member?.orgId === orgId ? { userId: member.userId, memberId: member.memberId } : null;
}

/** Where the browser goes when it is done: the conversation where Connect was pressed. */
export function slackReturnUrl({ teamId, channelId }: SlackClick): string {
  return `https://slack.com/app_redirect?${new URLSearchParams({ team: teamId, channel: channelId })}`;
}

export type SlackConnectResult =
  | { state: "connected"; service: string; label: string; scope: ConnectScope }
  | { state: "failed"; service: string };

/** Before telling the waiting turn to stop: its card then says to send the request again instead of "failed". */
export async function markNewAccountSignIn(interactionId: string): Promise<void> {
  await putState(NEW_ACCOUNT_PREFIX, interactionId, "1", 60 * 60 * 1000);
}

/**
 * Show in Slack how a clicked link's sign-in ended. The person sees it in place of their private link. For the Connect
 * button, the thread also learns who connected what and who can use it, never the account's name or data.
 * `resumed`: the chat turn took the result, so its own card and reply report it.
 * Returns whether Slack shows the result.
 */
export async function reportSlackConnect(link: ConnectLink, result: SlackConnectResult, resumed: boolean): Promise<boolean> {
  const { slack, nonce } = link;
  if (!slack || !nonce) return false;
  const app = await slackConnectionForTeam(slack.teamId, true);
  if (app?.id !== slack.installationId || app.organizationId !== link.orgId) return false;
  const t = COPY[slack.locale];
  const service = escapeMrkdwn(result.service);
  const lines = result.state === "connected"
    ? [`:white_check_mark: *${t.connected(service)}* · ${escapeMrkdwn(result.label)}`, t.access[result.scope], ...(link.callbackUrl && !resumed ? [t.resend] : [])]
    : [`:warning: *${t.failed(service)}*`, t.retry];
  const card: SlackSignInCardPayload = { text: result.state === "connected" ? t.connected(result.service) : t.failed(result.service), blocks: [section(lines.join("\n"))] };
  const post = (operation: string, body: Record<string, unknown>) =>
    requestSlack(app, operation, { channel: slack.channelId, ...body }).then((response) => response.ok === true).catch(() => false);
  const direct = slack.channelId.startsWith("D");
  const thread = slack.threadTs ? { thread_ts: slack.threadTs } : {};

  let shared = false;
  if (!direct && !link.callbackUrl && result.state === "connected") {
    // The room may have been shared with another organization since the click.
    const { audience } = await readSlackRoom(app.botToken, slack.channelId, AbortSignal.timeout(SLACK_VERIFICATION_MS));
    if (audience !== "external" && audience !== "unknown") {
      const kind = result.scope === "personal" ? "personal" : app.allowTeamAccountsInChannels ? "team" : "teamDirect";
      const text = t.shared[kind](`<@${slack.userId}>`, service);
      shared = await post("chat.postMessage", { ...thread, text, unfurl_links: false });
    }
  }
  await storeSlackSignInSettled(nonce, card).catch(() => undefined);
  const responseUrl = await consumeSlackSignInResponseUrl(nonce).catch(() => null);
  if (responseUrl && await deliverSlackSignInResponseUrl(responseUrl, card, fetchSlack)) return true;
  if (resumed) return true;
  const told = direct
    ? await post("chat.postMessage", { ...thread, ...card })
    : await post("chat.postEphemeral", { ...(shared || link.callbackUrl ? thread : {}), user: slack.userId, ...card });
  return told || shared;
}
