// Local Slack consent page and Web API for tests that exercise an installation.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const clientId = "e2e-slack-client";
const clientSecret = "e2e-slack-secret";
const signingSecret = "e2e-slack-signing-secret";
const localHosts = ["127.0.0.1", "localhost"];

export async function startFakeSlack({
  teamId = "TE2E", workspaceName = "E2E Slack", botToken = "xoxb-e2e-slack", botUserId = "UBOT", appId = "AE2E",
  installer, handleRequest,
} = {}) {
  const codes = new Map();
  const operations = [];
  const clientAuth = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method === "GET" && url.pathname === "/oauth/v2/authorize") {
      const redirectUri = url.searchParams.get("redirect_uri");
      const state = url.searchParams.get("state");
      const callback = URL.canParse(redirectUri) ? new URL(redirectUri) : null;
      if (!callback || callback.protocol !== "http:" || !localHosts.includes(callback.hostname) ||
          callback.pathname !== "/api/slack/oauth/callback" || !state || url.searchParams.get("client_id") !== clientId) {
        return res.writeHead(400).end("Invalid Slack authorization request");
      }
      const code = randomUUID();
      codes.set(code, redirectUri);
      callback.search = new URLSearchParams({ state, code }).toString();
      const allow = callback.href.replaceAll("&", "&amp;");
      callback.search = new URLSearchParams({ state, error: "access_denied" }).toString();
      const cancel = callback.href.replaceAll("&", "&amp;");
      return res.writeHead(200, { "content-type": "text/html" }).end(
        `<!doctype html><title>Slack</title><h1>Add Waka to Slack</h1><a href="${allow}">Allow</a> <a href="${cancel}">Cancel</a>`,
      );
    }
    if (handleRequest && !["/api/oauth.v2.access", "/api/auth.revoke", "/api/apps.uninstall"].includes(url.pathname)) {
      return handleRequest(req, res);
    }
    if (req.method !== "POST") return res.writeHead(404).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const fields = new URLSearchParams(body);
    operations.push(url.pathname);
    if (url.pathname === "/api/oauth.v2.access") {
      if (req.headers.authorization !== clientAuth) return json({ ok: false, error: "bad_client_secret" });
      const code = fields.get("code");
      if (codes.get(code) !== fields.get("redirect_uri")) return json({ ok: false, error: "invalid_code" });
      codes.delete(code);
      return json({
        ok: true, token_type: "bot", access_token: botToken,
        team: { id: teamId, name: workspaceName }, bot_user_id: botUserId, app_id: appId,
        ...(installer ? { authed_user: { id: "UINSTALLER" } } : {}),
      });
    }
    if (req.headers.authorization !== `Bearer ${botToken}`) return json({ ok: false, error: "invalid_auth" });
    if (url.pathname === "/api/users.info" && installer && fields.get("user") === "UINSTALLER") {
      const { email, name, confirmed = true } = installer;
      return json({ ok: true, user: {
        id: "UINSTALLER", team_id: teamId, deleted: false, is_bot: false, is_app_user: false, is_restricted: false, is_ultra_restricted: false,
        is_email_confirmed: confirmed, tz: "America/New_York", profile: { email, real_name: name },
      } });
    }
    if (url.pathname === "/api/auth.revoke") return json({ ok: true, revoked: true });
    if (url.pathname === "/api/apps.uninstall") {
      const ok = fields.get("client_id") === clientId && fields.get("client_secret") === clientSecret;
      return json(ok ? { ok: true } : { ok: false, error: "bad_client_secret" });
    }
    return json({ ok: false, error: "unknown_method" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    env: {
      WAKA_E2E_SLACK_ORIGIN: `http://127.0.0.1:${server.address().port}`,
      SLACK_CLIENT_ID: clientId,
      SLACK_CLIENT_SECRET: clientSecret,
      SLACK_SIGNING_SECRET: signingSecret,
    },
    operations,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
