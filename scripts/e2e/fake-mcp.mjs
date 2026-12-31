// Fake custom team MCP server: stateless Streamable HTTP answering JSON, listening on 127.0.0.1 only.
// - /mcp accepts only Authorization: Bearer e2e-mcp-token (anything else gets 401).
// - /oauth/mcp is the same server behind OAuth: this process is also its authorization server (protected resource and
//   authorization server metadata, dynamic registration, an /authorize that approves at once and redirects back with a code,
//   and /token with PKCE and refresh tokens).
// Tools: lookup_order (read-only), cancel_order (annotated destructive), and order_photo
// (returns an image). serverInfo declares an inline SVG icon. Every tools/call is recorded in mcp.calls (name, arguments, authorization, path).
// The web app needs WAKA_MCP_ALLOW_PRIVATE=1 to reach the loopback address.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

export const FAKE_MCP_TOKEN = "e2e-mcp-token";

/** A 1×1 PNG returned by order_photo. */
const PHOTO = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** The icon serverInfo declares (MCP 2025-11-25): a green tile with three lines, inline so the loopback server needs no favicon. */
const ICON = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#0E7C66"/><path d="M14 15h20v4H14zm0 7h20v4H14zm0 7h13v4H14z" fill="#fff"/></svg>',
).toString("base64")}`;

const TOOLS = [
  {
    name: "lookup_order",
    description: "Look up an order by id and return its shipping status.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "cancel_order",
    description: "Cancel an order that has not shipped.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "order_photo",
    description: "Photo of an order's package.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
];

export async function startFakeMcp() {
  const routes = new Map();
  const state = { calls: [], requests: 0 };
  const oauth = { extraTools: [], registrations: [], refreshes: 0, seq: 0, codes: new Map(), access: new Set(), refresh: new Set() };
  let base = "";

  const json = (res, status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const readBody = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  };
  const issue = (res) => {
    oauth.seq += 1;
    const access = `e2e-oauth-access-${oauth.seq}`;
    const refresh = `e2e-oauth-refresh-${oauth.seq}`;
    oauth.access.add(access);
    oauth.refresh.add(refresh);
    json(res, 200, { access_token: access, token_type: "Bearer", expires_in: 3600, refresh_token: refresh });
  };

  /** The authorization server side of /oauth/mcp. Returns true when it answered. */
  async function oauthRoute(req, res, url) {
    const path = url.pathname;
    if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource/oauth/mcp" || path === "/.well-known/oauth-protected-resource")) {
      json(res, 200, { resource: `${base}/oauth/mcp`, authorization_servers: [base] });
      return true;
    }
    if (req.method === "GET" && path === "/.well-known/oauth-authorization-server") {
      json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
      return true;
    }
    if (path.startsWith("/.well-known/")) {
      res.writeHead(404).end();
      return true;
    }
    if (req.method === "POST" && path === "/register") {
      const body = JSON.parse((await readBody(req)) || "{}");
      oauth.registrations.push(body);
      json(res, 201, { ...body, client_id: `e2e-client-${oauth.registrations.length}` });
      return true;
    }
    if (req.method === "GET" && path === "/authorize") {
      const q = url.searchParams;
      if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("redirect_uri") || !q.get("client_id")) {
        json(res, 400, { error: "invalid_request" });
        return true;
      }
      oauth.seq += 1;
      const code = `e2e-code-${oauth.seq}`;
      oauth.codes.set(code, { clientId: q.get("client_id"), redirectUri: q.get("redirect_uri"), challenge: q.get("code_challenge") });
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("code", code);
      if (q.get("state")) back.searchParams.set("state", q.get("state"));
      res.writeHead(302, { location: back.href }).end();
      return true;
    }
    if (req.method === "POST" && path === "/token") {
      const form = new URLSearchParams(await readBody(req));
      if (form.get("grant_type") === "authorization_code") {
        const pending = oauth.codes.get(form.get("code") ?? "");
        oauth.codes.delete(form.get("code") ?? "");
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!pending || pending.clientId !== form.get("client_id") || pending.redirectUri !== form.get("redirect_uri") || pending.challenge !== challenge) {
          json(res, 400, { error: "invalid_grant" });
          return true;
        }
        issue(res);
        return true;
      }
      if (form.get("grant_type") === "refresh_token" && oauth.refresh.delete(form.get("refresh_token") ?? "")) {
        oauth.refreshes += 1;
        issue(res);
        return true;
      }
      json(res, 400, { error: "invalid_grant" });
      return true;
    }
    return false;
  }

  const server = createServer(async (req, res) => {
    state.requests += 1;
    const url = new URL(req.url ?? "/", base || "http://fake.local");
    if (routes.has(url.pathname)) return routes.get(url.pathname)(req, res, await readBody(req));
    if (await oauthRoute(req, res, url)) return;
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${FAKE_MCP_TOKEN}`) {
        res.writeHead(401, { "content-type": "text/plain" }).end("invalid token");
        return;
      }
    } else if (url.pathname === "/oauth/mcp") {
      const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : "";
      if (!oauth.access.has(bearer)) {
        res
          .writeHead(401, { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/oauth/mcp"` })
          .end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
    } else {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let message;
    try {
      message = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const reply = (result) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    if (message.method === "initialize") {
      reply({
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "e2e-orders", version: "1.0.0", icons: [{ src: ICON, mimeType: "image/svg+xml", sizes: ["any"] }] },
      });
      return;
    }
    if (message.method === "tools/list") {
      reply({ tools: url.pathname === "/oauth/mcp" ? [...TOOLS, ...oauth.extraTools] : TOOLS });
      return;
    }
    if (message.method === "tools/call") {
      const name = message.params?.name;
      const args = message.params?.arguments ?? {};
      state.calls.push({ name, arguments: args, authorization: req.headers.authorization, path: url.pathname });
      if (name === "lookup_order") {
        reply({ content: [{ type: "text", text: `Order ${String(args.id)}: shipped on 2026-11-06 via e2e-express` }] });
      } else if (name === "cancel_order") {
        reply({ content: [{ type: "text", text: `Order ${String(args.id)} cancelled` }] });
      } else if (name === "order_photo") {
        reply({ content: [{ type: "text", text: `Package photo of order ${String(args.id)}` }, { type: "image", data: PHOTO, mimeType: "image/png" }] });
      } else {
        reply({ isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] });
      }
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  base = `http://127.0.0.1:${port}`;
  return {
    url: `${base}/mcp`,
    routes,
    oauthUrl: `${base}/oauth/mcp`,
    get calls() {
      return state.calls;
    },
    get requests() {
      return state.requests;
    },
    oauth,
    env: { WAKA_MCP_ALLOW_PRIVATE: "1" },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
