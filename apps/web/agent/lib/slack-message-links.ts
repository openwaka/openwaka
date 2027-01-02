import type { callSlackApi, SlackApiResponse } from "eve/channels/slack";

import { requestSlack } from "./slack-webhook";

type Workspace = { slackTeamId: string; botToken: string; request?: typeof callSlackApi };
const TIMESTAMP = /^\d{10}\.\d{6}$/;
const origins = new Map<string, { value: Promise<string | undefined>; expires: number }>();

function verifiedOrigin(team: string, auth?: SlackApiResponse) {
  if (auth?.ok !== true || auth.team_id !== team || typeof auth.url !== "string") return;
  const url = URL.parse(auth.url);
  if (url && url.protocol === "https:" && !url.username && !url.password && !url.port &&
      /^[a-z0-9-]{1,63}(?:\.enterprise)?\.slack\.com$/.test(url.hostname)) return url.origin;
}

function remember(team: string, value: Promise<string | undefined>) {
  origins.delete(team);
  if (origins.size >= 256) origins.delete(origins.keys().next().value!);
  const entry = { value, expires: Date.now() + 3_600_000 };
  origins.set(team, entry);
  void value.then(origin => {
    if (!origin) entry.expires = Date.now() + 60_000;
  });
  return value;
}

// The reaction scope check already calls auth.test. Reuse its response even on failure.
export function rememberSlackOrigin(team: string, auth?: SlackApiResponse) {
  remember(team, Promise.resolve(verifiedOrigin(team, auth)));
}

export function slackWorkspaceOrigin(source: Workspace) {
  const team = source.slackTeamId;
  const entry = origins.get(team);
  if (entry && entry.expires > Date.now()) return entry.value;
  const request = requestSlack({ ...source, signal: AbortSignal.timeout(700) }, "auth.test", {});
  return remember(team, request.then(auth => verifiedOrigin(team, auth)).catch(() => undefined));
}

// Slack's chat.getPermalink format keeps the child's full timestamp in the path.
export function slackMessageLink(origin: string | undefined, channel: string, ts: string, root = ts) {
  if (!origin || !/^[CG][A-Z0-9]{1,31}$/.test(channel) || !TIMESTAMP.test(ts) || !TIMESTAMP.test(root)) return;
  return `${origin}/archives/${channel}/p${ts.replace(".", "")}` + (root === ts ? "" : `?thread_ts=${root}&cid=${channel}`);
}
