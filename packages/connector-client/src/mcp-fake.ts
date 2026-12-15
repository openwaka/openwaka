/**
 * Test remote MCP server: low-level Server from the official SDK with stateless Streamable HTTP on a random 127.0.0.1 port.
 * The client needs allowPrivateNetwork to connect (loopback address).
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export type FakeMcpTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  /** Return an MCP CallToolResult; thrown errors are returned by the SDK as isError results. */
  handler?: (args: Record<string, unknown>) => unknown | Promise<unknown>;
};

export type FakeMcpServer = {
  url: string;
  /** Headers for each HTTP request, in arrival order. */
  requests: IncomingHttpHeaders[];
  /** Received tools/call requests: tool name and arguments. */
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  /** Present with the oauth option: what the built-in authorization server saw. */
  oauth?: FakeOAuthServer;
  close: () => Promise<void>;
};

type FakeOAuthServer = {
  /** Dynamic client registration requests (bodies). */
  registrations: Array<Record<string, unknown>>;
  /** Query parameters of /authorize requests. */
  authorizations: URLSearchParams[];
  /** Successful refresh_token grants. */
  refreshes: number;
  /** Invalidate every access and refresh token, as if the grant were revoked. */
  revoke: () => void;
};

export async function startFakeMcpServer(options: {
  tools: FakeMcpTool[];
  /** These headers (lowercase names) must match exactly, or the server returns 401. */
  requireHeaders?: Record<string, string>;
  /** Tools per page for pagination tests. Defaults to all tools on one page. */
  pageSize?: number;
  /** Return this HTTP status directly, without MCP. */
  failStatus?: number;
  /** For invalid credentials, echo the received Authorization value without its scheme in the 401 body (for redaction tests). */
  echoCredentials?: boolean;
  /** Never respond to notifications/initialized (for handshake timeout tests). */
  hangOnInitialized?: boolean;
  /** Respond with SSE (text/event-stream) instead of JSON, as many production servers do. */
  sse?: boolean;
  /** Icons the server declares in serverInfo (MCP 2025-11-25). */
  icons?: Array<{ src: string; mimeType?: string; sizes?: string[]; theme?: "light" | "dark" }>;
  /**
   * Also act as the server's OAuth authorization server (MCP authorization spec): protected resource and authorization server
   * metadata, dynamic registration, an /authorize that approves at once and redirects back with a code, and /token with PKCE and
   * rotating refresh tokens. /mcp then requires one of its Bearer tokens. The MCP endpoint stays at /mcp.
   */
  oauth?: {
    accessTokenTtlSeconds?: number; dynamicRegistration?: boolean; clientIdMetadataDocuments?: boolean;
    /** Override fields of the authorization server metadata (given the server's base URL), e.g. a foreign token endpoint. */
    metadata?: (base: string) => Record<string, unknown>;
  };
}): Promise<FakeMcpServer> {
  const requests: IncomingHttpHeaders[] = [];
  const calls: FakeMcpServer["calls"] = [];

  function mcpServer(): Server {
    const server = new Server({ name: "fake-mcp", version: "1.2.3", ...(options.icons ? { icons: options.icons } : {}) }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async (request) => {
      const start = Number(request.params?.cursor ?? 0) || 0;
      const size = options.pageSize ?? options.tools.length;
      const page = options.tools.slice(start, start + size);
      const next = start + size < options.tools.length ? String(start + size) : undefined;
      return {
        tools: page.map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          inputSchema: (tool.inputSchema ?? { type: "object", properties: {} }) as { type: "object" },
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema as { type: "object" } } : {}),
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        })),
        ...(next ? { nextCursor: next } : {}),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      calls.push({ name: request.params.name, arguments: args });
      const tool = options.tools.find((item) => item.name === request.params.name);
      if (!tool) return { isError: true, content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }] };
      if (!tool.handler) return { content: [{ type: "text", text: "ok" }] };
      return (await tool.handler(args)) as { content: [] };
    });
    return server;
  }

  let base = "";
  const issued = { seq: 0, codes: new Map<string, { clientId: string; redirectUri: string; challenge: string; resource: string | null }>(), access: new Map<string, number>(), refresh: new Set<string>() };
  const fakeOAuth: FakeOAuthServer | undefined = options.oauth
    ? {
        registrations: [],
        authorizations: [],
        refreshes: 0,
        revoke: () => {
          issued.access.clear();
          issued.refresh.clear();
        },
      }
    : undefined;

  function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  }

  async function readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  }

  function issue(res: ServerResponse) {
    issued.seq += 1;
    const ttl = options.oauth?.accessTokenTtlSeconds ?? 3600;
    const accessToken = `fake-access-${issued.seq}`;
    const refreshToken = `fake-refresh-${issued.seq}`;
    issued.access.set(accessToken, Date.now() + ttl * 1000);
    issued.refresh.add(refreshToken);
    json(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: ttl, refresh_token: refreshToken, scope: "mcp" });
  }

  /** Returns true when the request was an OAuth endpoint and has been answered. */
  async function oauthRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!options.oauth || !fakeOAuth) return false;
    const path = url.pathname;
    if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource/mcp" || path === "/.well-known/oauth-protected-resource")) {
      json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["mcp"] });
      return true;
    }
    if (req.method === "GET" && path === "/.well-known/oauth-authorization-server") {
      json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        ...(options.oauth.dynamicRegistration === false ? {} : { registration_endpoint: `${base}/register` }),
        ...(options.oauth.clientIdMetadataDocuments ? { client_id_metadata_document_supported: true } : {}),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        ...options.oauth.metadata?.(base),
      });
      return true;
    }
    if (path.startsWith("/.well-known/")) {
      res.writeHead(404).end();
      return true;
    }
    if (req.method === "POST" && path === "/register") {
      const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
      fakeOAuth.registrations.push(body);
      json(res, 201, { ...body, client_id: `fake-client-${fakeOAuth.registrations.length}`, client_id_issued_at: Math.floor(Date.now() / 1000) });
      return true;
    }
    if (req.method === "GET" && path === "/authorize") {
      const query = url.searchParams;
      fakeOAuth.authorizations.push(query);
      const redirectUri = query.get("redirect_uri");
      const challenge = query.get("code_challenge");
      if (query.get("response_type") !== "code" || !redirectUri || !challenge || query.get("code_challenge_method") !== "S256" || !query.get("client_id")) {
        json(res, 400, { error: "invalid_request" });
        return true;
      }
      issued.seq += 1;
      const code = `fake-code-${issued.seq}`;
      issued.codes.set(code, { clientId: query.get("client_id")!, redirectUri, challenge, resource: query.get("resource") });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      if (query.get("state")) back.searchParams.set("state", query.get("state")!);
      res.writeHead(302, { location: back.href }).end();
      return true;
    }
    if (req.method === "POST" && path === "/token") {
      const form = new URLSearchParams(await readBody(req));
      const basic = req.headers.authorization?.startsWith("Basic ") ? Buffer.from(req.headers.authorization.slice(6), "base64").toString("utf8").split(":")[0] : undefined;
      const clientId = form.get("client_id") ?? (basic ? decodeURIComponent(basic) : null);
      if (form.get("grant_type") === "authorization_code") {
        const pending = issued.codes.get(form.get("code") ?? "");
        issued.codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const resourceOk = !pending?.resource || form.get("resource") === pending.resource;
        if (!pending || pending.clientId !== clientId || pending.redirectUri !== form.get("redirect_uri") || pending.challenge !== challenge || !resourceOk) {
          json(res, 400, { error: "invalid_grant" });
          return true;
        }
        issue(res);
        return true;
      }
      if (form.get("grant_type") === "refresh_token") {
        const refreshToken = form.get("refresh_token") ?? "";
        if (!issued.refresh.delete(refreshToken)) {
          json(res, 400, { error: "invalid_grant", error_description: "refresh token is not valid" });
          return true;
        }
        fakeOAuth.refreshes += 1;
        issue(res);
        return true;
      }
      json(res, 400, { error: "unsupported_grant_type" });
      return true;
    }
    return false;
  }

  const http = createServer(async (req, res) => {
    requests.push(req.headers);
    if (options.oauth) {
      const url = new URL(req.url ?? "/", base);
      if (await oauthRoute(req, res, url)) return;
      if (url.pathname !== "/mcp") {
        res.writeHead(404).end();
        return;
      }
      const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : "";
      const expires = issued.access.get(bearer);
      if (!expires || expires < Date.now()) {
        res
          .writeHead(401, { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` })
          .end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
    }
    if (options.failStatus) {
      res.writeHead(options.failStatus, { "content-type": "text/plain" }).end(`failed ${options.failStatus}`);
      return;
    }
    for (const [name, value] of Object.entries(options.requireHeaders ?? {})) {
      if (req.headers[name] !== value) {
        const echoed = String(req.headers[name] ?? "").replace(/^\S+\s+/, "");
        res.writeHead(401, { "content-type": "text/plain" }).end(options.echoCredentials ? `invalid token ${echoed}` : "bad credentials");
        return;
      }
    }
    if (req.method !== "POST") {
      // Include a JSON body as stateless production servers do; the client cancels this unread body.
      res.writeHead(405, { "content-type": "application/json" }).end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (options.hangOnInitialized && (body as { method?: unknown })?.method === "notifications/initialized") return;
    const server = mcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !options.sse });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  return {
    url: `${base}/mcp`,
    requests,
    calls,
    ...(fakeOAuth ? { oauth: fakeOAuth } : {}),
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}
