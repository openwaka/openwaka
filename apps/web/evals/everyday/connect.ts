import { companion, type Case, type Web } from "../user-cases/fixture";
import { bounded } from "../slack/observe";
import { turn } from "./fixture";

export const catalog = () => companion<typeof import("../../lib/api/catalog-connection")>("./lib/api/catalog-connection.ts");
export const companionApi = () => companion<typeof import("../../lib/api/chat-connect")>("./lib/api/chat-connect.ts");

export async function challenge(web: Web, service: string, another = false, channel = false) {
  const op = channel ? { toolName: "connect_chat_app", input: { channel: service } } :
    { toolName: "connector_connect", input: { service, scope: "personal", ...(another && { another }) } };
  const flow = await turn(web, [[op]], "Connect " + service);
  const url = flow.open[0]?.request.link?.url;
  const token = url && new URL(url).origin === web.f.setup.slack.origin ? new URL(url).pathname.split("/").at(-1) : undefined;
  const { openConnectLink } = await import("../../lib/connect-link");
  const target = token ? openConnectLink(token) : null;
  web.f.check(flow.open.length === 0 || (flow.open.length === 1 && flow.open[0].request.kind === "sign-in" &&
    target?.service === service && target.memberId === web.actor.memberId && target.userId === web.actor.userId),
    service + " interaction identity");
  return { ...flow, token, target, cancel: async () => {
    if (!flow.open.length) return;
    await flow.session.cancel();
    const end = await bounded(flow.session.nextTurn(), service + " cancellation", web.f.signal);
    if (end.status !== "cancelled" || flow.session.pendingInteractions.length) throw new Error("Pending sign-in");
  } };
}

export async function start(web: Web, token: string, fields: Record<string, string> = {}) {
  const origin = web.f.setup.slack.origin;
  const login = await companionApi().startChatConnect(new Request(origin + "/api/connect/start", {
    method: "POST", headers: { origin, cookie: web.cookie }, body: new URLSearchParams({ token, ...fields }),
  }));
  if (login.status !== 303) throw new Error("Bad start response " + login.status);
  const url = new URL(login.headers.get("location")!, origin);
  return { url, state: url.searchParams.get("state"), cookie: login.headers.getSetCookie().map(c => c.split(";")[0]).join("; ") };
}

export async function complete(f: Case, login: Awaited<ReturnType<typeof start>>) {
  if (login.url.origin !== "https://oauth.example.test" || !/^\/req_\d+$/.test(login.url.pathname))
    throw new Error("Unexpected provider redirect " + login.state);
  const oauth = await fetch(f.setup.connector.origin + "/oauth" + login.url.pathname, { redirect: "manual", signal: f.signal });
  const callback = oauth.headers.get("location");
  if (oauth.status !== 302 || callback !== f.setup.slack.origin + "/connect/callback") throw new Error("Unexpected local callback");
  const done = await companionApi().finishChatConnect(new Request(callback, { headers: { cookie: login.cookie } }));
  // A link created in Slack returns there. Every other link ends on the result page.
  const end = new URL(done.headers.get("location")!, callback);
  f.check(done.status === 303 && (end.searchParams.get("state") === "connected" || end.origin === "https://slack.com"),
    "provider callback completed");
}

export const accounts = (f: Case, org: string, service: string) => f.sql(
  'SELECT * FROM connection WHERE "organizationId"=$1 AND provider=$2', org, service);
