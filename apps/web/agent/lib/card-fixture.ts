import { createHmac, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestUsers } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import type { TeamsHandle, TeamsMessageActivity } from "eve/channels/teams";

import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { readTeamsSettings } from "../../lib/teams-config";
import slack from "../channels/slack";
import { slackWorkspace } from "./slack-room-fixture";
import { installedTeamsHandle } from "./teams-directory";
import { connectorFetch } from "./teams-messaging";
import { loadWebChannel } from "./web-channel-fixture";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cards are read by path
export type Json = Record<string, any>;
type Call = { operation: string; body: Json };

/** The handler of a channel's route. */
export function channelRoute(channel: { routes: readonly { method: string; path?: string; transport?: string }[] }, method: string, path?: string) {
  const route = channel.routes.find(entry => entry.method === method && (!path || entry.path === path)) as unknown as
    { handler(request: Request, args: RouteHandlerArgs<never>): Promise<Response> };
  return route.handler;
}

/** What a route leaves running after its answer. */
export function laterTasks() {
  const tasks: Promise<unknown>[] = [];
  const waitUntil = (task: Promise<unknown>) => void tasks.push(task);
  return {
    waitUntil, args: { waitUntil } as unknown as RouteHandlerArgs<never>,
    async done() { for (let done = 0; done < tasks.length;) done += (await Promise.all(tasks.slice(done))).length; },
  };
}

const webhook = channelRoute(slack, "POST");
const secret = "fixture-secret";

/**
 * A team that gets cards from Waka, with everything sent to them recorded. Ada is an admin in Slack, Grace is an admin in Teams,
 * Hugo is an admin who uses neither, and Lin is a member in Slack.
 */
export async function cardWorkspace(t: TestContext) {
  const lin = randomUUID(), grace = randomUUID(), hugo = randomUUID();
  const email = (id: string) => id + "@example.test";
  const f = await slackWorkspace(t, { ULIN: email(lin) });
  const { orgId, userId: ada } = f;
  const tenantId = randomUUID(), connectionId = randomUUID(), dm = "direct-" + randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  Object.assign(process.env, {
    SLACK_SIGNING_SECRET: secret, WAKA_BILLING: "0", BETTER_AUTH_URL: "https://waka.example.test", RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "mail.example.test",
    WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(), TEAMS_TENANT_ID: tenantId, MICROSOFT_TENANT_ID: randomUUID(),
  });
  const people = [[lin, "Lin", "member", "zh"], [grace, "Grace", "admin", "de"], [hugo, "Hugo", "admin", "en"]] as const;
  await db.insert(tables.user).values(people.map(([id, name, , locale]) => ({ id, name, email: email(id), emailVerified: true, locale })));
  t.after(() => dropTestUsers([lin, grace, hugo]));
  const memberId = (userId: string) => `m-${orgId}-${userId}`;
  await db.insert(tables.member).values(people.map(([id, , role]) => ({ id: memberId(id), organizationId: orgId, userId: id, role })));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await db.update(tables.user).set({ name: "Ada" }).where(eq(tables.user.id, ada));
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenantId, botId: "bot", serviceUrl });
  const from = { id: "grace-teams", aadObjectId: randomUUID(), tenantId, userRole: "member", email: email(grace), userPrincipalName: email(grace) };
  await db.insert(tables.chat).values({
    organizationId: orgId, platform: "teams", chatType: "p2p", threadRootId: memberId(grace), channelId: JSON.stringify({
      teamsConnectionId: connectionId, teamsTenantId: tenantId, teamsUserId: from.id, teamsAadObjectId: from.aadObjectId,
      teamsConversationType: "personal", teamsConversationId: dm, teamsReplyToId: "",
    }),
  });
  setSessionResolverForTests(async request => request.headers.get("x-user"));
  t.after(() => setSessionResolverForTests());

  const web = await loadWebChannel();
  /** What Slack answers instead, by operation. */
  const slackAnswers: Record<string, () => Response> = {};
  const slackCalls: Call[] = [], teamsCalls: Call[] = [], emails: { to: string[]; subject: string; text: string }[] = [];
  const passed = globalThis.fetch;
  let serial = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.resend.com") {
      emails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "sent" });
    }
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (url.hostname === "smba.trafficmanager.net") {
      if (url.pathname.endsWith("/members/" + from.id)) return Response.json(from);
      if (url.pathname.endsWith("/pagedmembers")) return Response.json({ members: [from] });
      if (url.pathname.endsWith("/members")) return Response.json([from]);
      teamsCalls.push({ operation: `${init!.method} ${url.pathname.split("/activities")[1]}`, body: JSON.parse(String(init!.body)) });
      return Response.json({ id: "activity-" + ++serial });
    }
    if (url.hostname === "hooks.slack.com") {
      slackCalls.push({ operation: "response_url", body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    }
    const operation = url.pathname.split("/").at(-1)!;
    if (url.hostname !== "slack.com" || !/^(?:chat|views|conversations\.open)/.test(operation)) return passed(input, init);
    const raw = String(init?.body);
    const body: Json = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    for (const key of ["blocks", "view"]) if (typeof body[key] === "string") body[key] = JSON.parse(body[key]);
    slackCalls.push({ operation, body });
    if (slackAnswers[operation]) return slackAnswers[operation]();
    if (operation.startsWith("views.")) return Response.json({ ok: true, view: { id: "V1" } });
    if (operation === "conversations.open") return Response.json({ ok: true, channel: { id: "D" + body.users } });
    return Response.json({ ok: true, channel: /^[UW]/.test(body.channel) ? "D" + body.channel : body.channel, ts: `${++serial}.1` });
  });

  /** What the web page reads from someone's chat. */
  async function chat(userId: string) {
    const response = await channelRoute(web, "GET")(new Request("http://localhost/eve/v1/web", { headers: { "x-user": userId } }), {} as never);
    const { messages } = await response.json() as { messages: { parts: { text: string }[] }[] };
    return messages.map(message => message.parts[0]!.text);
  }
  const link = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } });
  /** A signed Slack request, with everything it leaves running finished. */
  async function send(payload: Json) {
    const body = new URLSearchParams({ payload: JSON.stringify({ api_app_id: "AAPP", team: { id: link!.slackTeamId }, user: { id: "USENDER" }, ...payload }) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const later = laterTasks();
    const response = await webhook(new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex"),
    } }), later.args);
    await later.done();
    return response;
  }
  const slackCard = () => slackCalls.findLast(call => call.operation === "chat.postMessage" && call.body.blocks && ["USENDER", "DUSENDER"].includes(call.body.channel))!.body;
  const press = (button: Json, change: Json = {}) => send({
    type: "block_actions", trigger_id: "trigger", channel: { id: "DUSENDER" }, message: { ts: "9.1" }, response_url: "https://hooks.slack.com/actions/T1/1/x",
    actions: [{ action_id: button.action_id, value: button.value }], ...change,
  });
  const teams = installedTeamsHandle(readTeamsSettings()!, { tenantId, serviceUrl, conversationType: "personal", conversationId: dm, bot: { id: "bot" }, triggeringUser: from }, new AbortController().signal, connectorFetch);
  const teamsCard = (call = teamsCalls.findLast(({ operation }) => operation === "POST ")!) => call.body.attachments[0].content as Json;
  /** Grace presses a button of a card in her private chat. */
  async function answerTeams(submit: (activity: TeamsMessageActivity, target: TeamsHandle, later: (task: Promise<unknown>) => void) => Promise<boolean>, value: Json, change: Json = {}) {
    const later = laterTasks();
    const activity = { id: randomUUID(), raw: { channelId: "msteams", from }, scope: "personal", conversation: { id: dm, conversationType: "personal" }, recipient: { id: "bot" },
      from, tenantId, serviceUrl, replyToId: "card", value, ...change } as unknown as TeamsMessageActivity;
    const handled = await submit(activity, teams, later.waitUntil);
    await later.done();
    return handled;
  }
  return { f, orgId, ada, lin, grace, hugo, memberId, from, slackAnswers, slackCalls, teamsCalls, emails, chat, send, slackCard, press, teamsCard, answerTeams };
}
