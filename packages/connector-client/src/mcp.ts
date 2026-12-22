/**
 * Client for custom remote team MCP servers, using the official SDK's Streamable HTTP transport. Shared by the web connection test and agent turn tools.
 *
 * Outbound connections are public-only: undici's connect.lookup checks DNS results on each connection and rejects private, loopback, link-local, and reserved addresses,
 * which also blocks DNS rebinding; literal IP addresses are checked before sending a request. HTTPS only.
 * `allowPrivateNetwork` is for local development and e2e only (WAKA_MCP_ALLOW_PRIVATE=1): it allows HTTP and private addresses.
 *
 * Headers (credentials) are sent only with requests and never included in error text: response bodies are redacted against header values before being shown in the page.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, ErrorCode, ListToolsResultSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { Agent, fetch as undiciFetch } from "undici";

const CLIENT_INFO = { name: "waka", version: "1.0.0" };
const DEFAULT_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 10_000;
/** Maximum response size, including SSE streams; disconnect when exceeded. */
const MCP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Maximum pages and tools to collect from tools/list. */
const MAX_LIST_PAGES = 10;
const MAX_TOOLS = 500;
const MAX_URL_LENGTH = 2048;
const MAX_HEADERS = 10;
const MAX_HEADER_NAME = 100;
const MAX_HEADER_VALUE = 4096;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Headers managed by the SDK or HTTP; teams cannot override these. */
const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "keep-alive",
  "last-event-id",
  "mcp-protocol-version",
  "mcp-session-id",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Stable reason codes exposed to the page and model:
 * - invalid_url: not HTTPS, invalid URL, or URL contains credentials.
 * - blocked_address: address resolves to a private, loopback, link-local, or reserved address.
 * - dns_failed: hostname could not be resolved.
 * - unauthorized: HTTP 401 / 403; credentials rejected.
 * - not_found: HTTP 404, usually an incorrect path.
 * - http_error: another non-2xx response (includes status).
 * - timeout, network: timeout, connection failure, or TLS failure. The request may have reached the server.
 * - protocol_error: not an MCP server (incorrect content type, unreadable JSON-RPC, or failed handshake).
 * - response_too_large: response exceeded MCP_MAX_RESPONSE_BYTES.
 * - tool_error: server returned a JSON-RPC error (invalid arguments, unknown tool, etc.); see rpcCode.
 */
export type McpErrorCode =
  | "invalid_url"
  | "blocked_address"
  | "dns_failed"
  | "unauthorized"
  | "not_found"
  | "http_error"
  | "timeout"
  | "network"
  | "protocol_error"
  | "response_too_large"
  | "tool_error";

export class McpClientError extends Error {
  readonly code: McpErrorCode;
  /** HTTP status code, when available. */
  readonly status?: number;
  /** JSON-RPC error code, for tool_error. */
  readonly rpcCode?: number;
  /** Server detail, redacted against header values and truncated to 300 characters. For page diagnostics and model argument correction only. */
  readonly detail?: string;

  constructor(code: McpErrorCode, message: string, extra: { status?: number; rpcCode?: number; detail?: string } = {}) {
    super(message);
    this.name = "McpClientError";
    this.code = code;
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.rpcCode !== undefined) this.rpcCode = extra.rpcCode;
    if (extra.detail) this.detail = extra.detail;
  }
}

export type McpEndpoint = { url: string; headers: Readonly<Record<string, string>> };

export type McpConnectOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
  /** Test injection; defaults to undici fetch with address checks. */
  fetchImpl?: typeof fetch;
};

export type McpToolInfo = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** Server annotations are hints, not guarantees. */
  readOnly?: boolean;
  destructive?: boolean;
};

/**
 * An icon the server declares for itself (serverInfo.icons, MCP 2025-11-25), as received apart from size limits. It is untrusted:
 * callers decide which, if any, to show (apps/web lib/mcp-icon.ts).
 */
export type McpIcon = { src: string; mimeType?: string; sizes?: string[]; theme?: "light" | "dark" };

export type McpServerInfo = { name: string; version: string; icons?: McpIcon[] };

/** Inline (data:) icons can be large; longer sources are dropped. */
const MCP_ICON_SRC_MAX = 100_000;
const MCP_ICONS_MAX = 8;

type McpContentItem =
  | { type: "text"; text: string }
  /** data is the base64 payload as the server sent it (responses are capped at MCP_MAX_RESPONSE_BYTES). */
  | { type: "image" | "audio"; mimeType: string; data?: string }
  /** An embedded resource carries text or a base64 blob. */
  | { type: "resource"; uri: string; mimeType?: string; text?: string; blob?: string }
  | { type: "resource_link"; uri: string; name?: string; mimeType?: string }
  | { type: "other" };

export type McpCallResult = {
  isError: boolean;
  content: McpContentItem[];
  structuredContent?: Record<string, unknown>;
};

/** `WAKA_MCP_ALLOW_PRIVATE=1` is for local development and e2e only; allows HTTP and private addresses. */
export function mcpAllowPrivateNetwork(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WAKA_MCP_ALLOW_PRIVATE === "1";
}

/** Validate on write and before every connection: HTTPS only (or HTTP when allowed), no embedded credentials, and literal IPs cannot be private. */
export function validateMcpUrl(
  raw: unknown,
  options: { allowPrivateNetwork?: boolean } = {},
): { ok: true; url: string } | { ok: false; code: "invalid_url" | "blocked_address" } {
  if (typeof raw !== "string") return { ok: false, code: "invalid_url" };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return { ok: false, code: "invalid_url" };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, code: "invalid_url" };
  }
  const allowed = options.allowPrivateNetwork ? ["https:", "http:"] : ["https:"];
  if (!allowed.includes(url.protocol)) return { ok: false, code: "invalid_url" };
  if (url.username || url.password || !url.hostname) return { ok: false, code: "invalid_url" };
  if (!options.allowPrivateNetwork && blockedHostname(url.hostname)) return { ok: false, code: "blocked_address" };
  url.hash = "";
  return { ok: true, url: url.toString() };
}

/**
 * Headers submitted by the page: at most 10; names must be HTTP tokens; values cannot contain newlines or control characters; SDK-managed headers are forbidden; names must be unique case-insensitively.
 * Returns names unchanged and values with surrounding whitespace trimmed; returns null when invalid.
 */
export function normalizeMcpHeaders(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) return null;
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!name || name.length > MAX_HEADER_NAME || !HEADER_NAME.test(name)) return null;
    const lower = name.toLowerCase();
    if (RESERVED_HEADERS.has(lower) || seen.has(lower)) return null;
    if (typeof rawValue !== "string") return null;
    const value = rawValue.trim();
    if (!value || value.length > MAX_HEADER_VALUE || /[\u0000-\u001f\u007f]/.test(value)) return null;
    seen.add(lower);
    out[name] = value;
  }
  return out;
}

/** Values shorter than this are not redacted: short custom header values are usually non-secret tenant or version identifiers, and redacting them could alter matching text in the body. */
const MIN_SECRET_LENGTH = 6;

/**
 * Header values to redact: the full value and the value after removing an auth scheme prefix such as `Bearer ` or `Basic `.
 * Servers often echo only the token, so redacting only the full value would miss it.
 */
export function mcpSecretValues(headers: Readonly<Record<string, string>>): string[] {
  const out = new Set<string>();
  for (const value of Object.values(headers)) {
    const trimmed = value.trim();
    out.add(trimmed);
    const scheme = /^[A-Za-z][A-Za-z0-9._~+-]*\s+(\S.*)$/.exec(trimmed);
    if (scheme?.[1]) out.add(scheme[1].trim());
  }
  return [...out].filter((secret) => secret.length >= MIN_SECRET_LENGTH);
}

/** Replace header values in text with [redacted] for model results, preserving the rest of the body. */
export function redactMcpSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out;
}

/** One session: handshake, list and call tools, then close. At most one session per server per turn. */
export class McpSession {
  private constructor(
    private readonly client: Client,
    private readonly secrets: readonly string[],
    private readonly timeoutMs: number,
  ) {}

  static async open(endpoint: McpEndpoint, options: McpConnectOptions = {}): Promise<McpSession> {
    const checked = validateMcpUrl(endpoint.url, options);
    if (!checked.ok) throw new McpClientError(checked.code, checked.code === "invalid_url" ? "Invalid MCP URL." : "MCP address is not allowed.");
    const secrets = mcpSecretValues(endpoint.headers);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const transport = new StreamableHTTPClientTransport(new URL(checked.url), {
      requestInit: { headers: { ...endpoint.headers } },
      fetch: limitedFetch(options.fetchImpl ?? guardedFetch(Boolean(options.allowPrivateNetwork))),
    });
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    // Bound the full handshake: the SDK times only initialize; notifications/initialized has no timeout and ignores the signal,
    // so a silent server would hang indefinitely. Close on timeout or turn cancellation; close aborts all in-flight transport requests.
    const deadline = options.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal]) : AbortSignal.timeout(timeoutMs);
    try {
      await untilAborted(client.connect(transport, { signal: deadline, timeout: timeoutMs }), deadline);
    } catch (error) {
      await client.close().catch(() => undefined);
      throw toClientError(error, secrets, deadline);
    }
    return new McpSession(client, secrets, timeoutMs);
  }

  serverInfo(): McpServerInfo | null {
    const info = this.client.getServerVersion();
    if (!info) return null;
    const icons = readIcons((info as { icons?: unknown }).icons);
    return { name: String(info.name ?? ""), version: String(info.version ?? ""), ...(icons.length > 0 ? { icons } : {}) };
  }

  /**
   * Read tools/list pages (up to 10 pages and 500 tools). Returns empty if the server does not support tools.
   * Send the request directly instead of using the SDK's listTools, which compiles a validator from the server's outputSchema; we do not use it.
   */
  async listTools(options: { signal?: AbortSignal } = {}): Promise<McpToolInfo[]> {
    if (!this.client.getServerCapabilities()?.tools) return [];
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES && tools.length < MAX_TOOLS; page += 1) {
      let result: { tools: Array<Record<string, unknown>>; nextCursor?: unknown };
      try {
        result = (await this.client.request({ method: "tools/list", params: cursor ? { cursor } : {} }, ListToolsResultSchema, {
          signal: options.signal,
          timeout: this.timeoutMs,
        })) as { tools: Array<Record<string, unknown>>; nextCursor?: unknown };
      } catch (error) {
        throw toClientError(error, this.secrets, options.signal);
      }
      for (const tool of result.tools) {
        if (tools.length >= MAX_TOOLS) break;
        tools.push(toolInfo(tool));
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  /**
   * tools/call. Send the request directly instead of using the SDK's callTool, which validates against outputSchema locally after the tool has run
   * and throws -32602 on mismatch, making it look like the arguments were invalid and nothing ran. Only server-returned JSON-RPC errors count as tool_error.
   */
  async callTool(name: string, args: Record<string, unknown>, options: { signal?: AbortSignal } = {}): Promise<McpCallResult> {
    let result: Record<string, unknown>;
    try {
      result = (await this.client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema, {
        signal: options.signal,
        timeout: this.timeoutMs,
      })) as Record<string, unknown>;
    } catch (error) {
      throw toClientError(error, this.secrets, options.signal);
    }
    const content = Array.isArray(result.content) ? result.content.map(contentItem) : [];
    const structured = asRecord(result.structuredContent);
    return { isError: result.isError === true, content, ...(structured ? { structuredContent: structured } : {}) };
  }

  async close(): Promise<void> {
    await this.client.close().catch(() => undefined);
  }
}

/**
 * The fetch every MCP-related request uses, OAuth discovery and token requests included: public HTTPS only with DNS checked on
 * each connection (unless allowPrivateNetwork), the response size cap, and a per-request timeout joined with the caller's signal.
 */
export function mcpFetch(options: McpConnectOptions & { maxResponseBytes?: number } = {}): typeof fetch {
  const inner = limitedFetch(options.fetchImpl ?? guardedFetch(Boolean(options.allowPrivateNetwork)), options.maxResponseBytes);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signals = [deadline, ...(options.signal ? [options.signal] : []), ...(init?.signal ? [init.signal] : [])];
    return inner(input, { ...init, signal: AbortSignal.any(signals) });
  }) as typeof fetch;
}

/** Map any error from an MCP-related request to a stable McpClientError (blocked address, DNS, timeout, network, HTTP status). */
export function asMcpClientError(error: unknown, secrets: readonly string[] = [], signal?: AbortSignal): McpClientError {
  return toClientError(error, secrets, signal);
}

/** Test connection performs the handshake, lists tools and closes. On failure, return a reason code and redacted detail without throwing. */
export async function probeMcpServer(
  endpoint: McpEndpoint,
  options: McpConnectOptions = {},
): Promise<
  | { ok: true; server: McpServerInfo | null; tools: McpToolInfo[] }
  | { ok: false; error: McpErrorCode; status?: number; detail?: string }
> {
  let session: McpSession | null = null;
  try {
    session = await McpSession.open(endpoint, options);
    const tools = await session.listTools({ signal: options.signal });
    return { ok: true, server: session.serverInfo(), tools };
  } catch (error) {
    const failure = toClientError(error, mcpSecretValues(endpoint.headers), options.signal);
    return {
      ok: false,
      error: failure.code,
      ...(failure.status !== undefined ? { status: failure.status } : {}),
      ...(failure.detail ? { detail: failure.detail } : {}),
    };
  } finally {
    await session?.close();
  }
}

// ---- Address validation ---------------------------------------------------------

/** The sandbox browser's proxy applies the same networks. */
export const BLOCKED_SUBNETS = {
  ipv4: [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["168.63.129.16", 32], // Azure platform endpoint.
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ],
  ipv6: [
    ["::", 128],
    ["::1", 128],
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["3fff::", 20],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8],
  ],
} as const;

const BLOCKED = new BlockList();
for (const [network, prefix] of BLOCKED_SUBNETS.ipv4) BLOCKED.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of BLOCKED_SUBNETS.ipv6) BLOCKED.addSubnet(network, prefix, "ipv6");

/** Disallowed addresses: private, loopback, link-local, reserved, and multicast. IPv4-mapped IPv6 is checked using its IPv4 address. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, "ipv4");
  if (family !== 6) return true;
  const mapped = mappedIpv4(address);
  if (mapped) return BLOCKED.check(mapped, "ipv4");
  // Only global unicast addresses are routable. Exclude the documentation range as well.
  return !/^[23][0-9a-f]{3}:/i.test(address) || BLOCKED.check(address, "ipv6");
}

function blockedHostname(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (isIP(bare)) return isBlockedAddress(bare);
  const lower = bare.toLowerCase().replace(/\.$/, "");
  return lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".internal");
}

/** Extract the IPv4 address from mapped forms such as `::ffff:a.b.c.d` and `::ffff:0a00:0001`. */
function mappedIpv4(address: string): string | null {
  const groups = expandIpv6(address);
  if (!groups) return null;
  if (groups.slice(0, 5).some((group) => group !== 0) || groups[5] !== 0xffff) return null;
  const high = groups[6]!;
  const low = groups[7]!;
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function expandIpv6(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  const tailV4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tailV4) {
    const parts = tailV4[1]!.split(".").map(Number);
    if (parts.some((part) => part > 255)) return null;
    text = `${text.slice(0, -tailV4[1]!.length)}${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((group) => Number.parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

class InsecureUrlError extends Error {
  constructor() {
    super("MCP requests must use HTTPS.");
    this.name = "InsecureUrlError";
  }
}

class BlockedAddressError extends Error {
  constructor() {
    super("MCP address is not allowed.");
    this.name = "BlockedAddressError";
  }
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** net.connect lookup: reject if DNS returns any disallowed address. */
function guardedLookup(hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback): void {
  dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error, []);
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((entry) => isBlockedAddress(entry.address))) {
      return callback(new BlockedAddressError() as NodeJS.ErrnoException, []);
    }
    if (typeof options === "object" && options?.all) return callback(null, list);
    return callback(null, list[0]!.address, list[0]!.family);
  });
}

/** Validate all DNS answers before storing an endpoint. The connection still performs its own lookup. */
export function publicHostname(hostname: string): Promise<boolean> {
  if (blockedHostname(hostname)) return Promise.resolve(false);
  if (isIP(hostname.replace(/^\[|\]$/g, ""))) return Promise.resolve(true);
  return new Promise(resolve => guardedLookup(hostname, { all: true }, error => resolve(!error)));
}

let guardedAgent: Agent | null = null;
let openAgent: Agent | null = null;

function guardedFetch(allowPrivateNetwork: boolean): typeof fetch {
  const agent = allowPrivateNetwork
    ? (openAgent ??= new Agent({ connect: { timeout: CONNECT_TIMEOUT_MS } }))
    : (guardedAgent ??= new Agent({ connect: { timeout: CONNECT_TIMEOUT_MS, lookup: guardedLookup as never } }));
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    // Every request, including OAuth endpoints named by discovery metadata, must be HTTPS: tokens and codes never go out in plain text.
    if (!allowPrivateNetwork && target.protocol !== "https:") throw new InsecureUrlError();
    if (!allowPrivateNetwork && blockedHostname(target.hostname)) throw new BlockedAddressError();
    // A redirect would reach its target without the HTTPS and hostname checks above, and an IP-literal target skips the DNS check.
    return (await undiciFetch(target, { ...(init as object), redirect: "error", dispatcher: agent } as never)) as unknown as Response;
  }) as typeof fetch;
}

/** Disconnect when the response body exceeds the limit, before buffering it all in memory. */
function limitedFetch(inner: typeof fetch, limit = MCP_MAX_RESPONSE_BYTES): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await inner(input, init);
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > limit) {
      await response.body?.cancel().catch(() => undefined);
      throw new ResponseTooLargeError();
    }
    if (!response.body) return response;
    // Use a manually managed stream instead of pipeThrough: the SDK cancels unused bodies (202, 405, completed SSE),
    // and cancelling through pipeThrough leaves an unhandled rejection with an undefined reason in Node, which exits the process.
    const reader = response.body.getReader();
    let seen = 0;
    const limited = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        seen += value.byteLength;
        if (seen > limit) {
          controller.error(new ResponseTooLargeError());
          reader.cancel().catch(() => undefined);
          return;
        }
        controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(limited, { status: response.status, statusText: response.statusText, headers: response.headers });
  }) as typeof fetch;
}

class ResponseTooLargeError extends Error {
  constructor() {
    super("MCP response too large.");
    this.name = "ResponseTooLargeError";
  }
}

// ---- Errors and results ---------------------------------------------------------

function toClientError(error: unknown, secrets: readonly string[], signal?: AbortSignal): McpClientError {
  if (error instanceof McpClientError) return error;
  const chain = causes(error);
  if (chain.some((item) => item instanceof InsecureUrlError)) return new McpClientError("invalid_url", "MCP requests must use HTTPS.");
  if (chain.some((item) => item instanceof BlockedAddressError)) return new McpClientError("blocked_address", "MCP address is not allowed.");
  if (chain.some((item) => item instanceof ResponseTooLargeError)) return new McpClientError("response_too_large", "MCP response too large.");
  const http = chain.find((item): item is StreamableHTTPError => item instanceof StreamableHTTPError);
  if (http) {
    const status = typeof http.code === "number" ? http.code : undefined;
    const detail = cleanDetail(http.message.replace(/^Streamable HTTP error: /, "").replace(/^(Error POSTing to endpoint|Failed to open SSE stream):\s*/, ""), secrets);
    if (status === 401 || status === 403) return new McpClientError("unauthorized", "MCP server rejected the credentials.", { status, detail });
    if (status === 404) return new McpClientError("not_found", "MCP endpoint not found.", { status, detail });
    if (status !== undefined && status >= 300) return new McpClientError("http_error", `MCP server returned HTTP ${status}.`, { status, detail });
    return new McpClientError("protocol_error", "MCP server response was not understood.", { detail });
  }
  const rpc = chain.find((item): item is McpError => item instanceof McpError);
  if (rpc) {
    if (rpc.code === ErrorCode.RequestTimeout) return new McpClientError("timeout", "MCP request timed out.");
    if (rpc.code === ErrorCode.ConnectionClosed) return new McpClientError("network", "MCP connection closed.");
    const detail = cleanDetail(rpc.message.replace(/^MCP error -?\d+: /, ""), secrets);
    return new McpClientError("tool_error", "MCP server returned an error.", { rpcCode: rpc.code, detail });
  }
  if (signal?.aborted || chain.some((item) => isAbort(item))) return new McpClientError("timeout", "MCP request timed out.");
  const codes = chain.map((item) => (item as { code?: unknown }).code).filter((code): code is string => typeof code === "string");
  if (codes.some((code) => code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA")) {
    return new McpClientError("dns_failed", "MCP host name could not be resolved.");
  }
  if (codes.some((code) => code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT" || code === "ETIMEDOUT")) {
    return new McpClientError("timeout", "MCP request timed out.");
  }
  if (chain.some((item) => item instanceof TypeError || (item as { code?: unknown }).code !== undefined)) {
    return new McpClientError("network", "MCP server could not be reached.");
  }
  if (chain.some((item) => item instanceof SyntaxError || (item as { name?: unknown }).name === "ZodError")) {
    return new McpClientError("protocol_error", "MCP server response was not understood.");
  }
  return new McpClientError("protocol_error", "MCP request failed.");
}

/** Whichever settles first, the promise or signal, wins; discard a later promise result after signal abort without leaving an unhandled rejection. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new McpClientError("timeout", "MCP request timed out."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new McpClientError("timeout", "MCP request timed out."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function causes(error: unknown): unknown[] {
  const out: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth += 1) {
    out.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

function isAbort(error: unknown): boolean {
  const name = (error as { name?: unknown })?.name;
  return name === "AbortError" || name === "TimeoutError";
}

function cleanDetail(text: string, secrets: readonly string[]): string | undefined {
  // For HTML error pages (gateway/CDN 404/405), keep only the leading explanation; the rest has no diagnostic value.
  const html = text.search(/<!doctype|<html/i);
  const body = html >= 0 ? text.slice(0, html) : text;
  const scrubbed = redactMcpSecrets(body, secrets).replace(/\s+/g, " ").replace(/[:\s]+$/, "").trim();
  if (!scrubbed) return undefined;
  return scrubbed.length > 300 ? `${scrubbed.slice(0, 300)}…` : scrubbed;
}

function toolInfo(tool: Record<string, unknown>): McpToolInfo {
  const annotations = asRecord(tool.annotations);
  const info: McpToolInfo = {
    name: String(tool.name ?? ""),
    inputSchema: asRecord(tool.inputSchema) ?? { type: "object" },
  };
  if (typeof tool.title === "string" && tool.title) info.title = tool.title;
  else if (typeof annotations?.title === "string" && annotations.title) info.title = annotations.title;
  if (typeof tool.description === "string" && tool.description) info.description = tool.description;
  if (typeof annotations?.readOnlyHint === "boolean") info.readOnly = annotations.readOnlyHint;
  if (typeof annotations?.destructiveHint === "boolean") info.destructive = annotations.destructiveHint;
  return info;
}

/** Keep well-formed icons only: at most MCP_ICONS_MAX, sources up to MCP_ICON_SRC_MAX characters. */
function readIcons(raw: unknown): McpIcon[] {
  if (!Array.isArray(raw)) return [];
  const icons: McpIcon[] = [];
  for (const entry of raw) {
    const icon = asRecord(entry);
    if (!icon || typeof icon.src !== "string" || !icon.src || icon.src.length > MCP_ICON_SRC_MAX) continue;
    const sizes = Array.isArray(icon.sizes) ? icon.sizes.filter((size): size is string => typeof size === "string" && size.length <= 32).slice(0, 8) : [];
    icons.push({
      src: icon.src,
      ...(typeof icon.mimeType === "string" && icon.mimeType.length <= 100 ? { mimeType: icon.mimeType } : {}),
      ...(sizes.length > 0 ? { sizes } : {}),
      ...(icon.theme === "light" || icon.theme === "dark" ? { theme: icon.theme } : {}),
    });
    if (icons.length === MCP_ICONS_MAX) break;
  }
  return icons;
}

function contentItem(raw: unknown): McpContentItem {
  const item = asRecord(raw);
  if (!item) return { type: "other" };
  if (item.type === "text" && typeof item.text === "string") return { type: "text", text: item.text };
  if ((item.type === "image" || item.type === "audio") && typeof item.mimeType === "string") {
    return { type: item.type, mimeType: item.mimeType, ...(typeof item.data === "string" ? { data: item.data } : {}) };
  }
  if (item.type === "resource") {
    const resource = asRecord(item.resource);
    if (resource && typeof resource.uri === "string") {
      return {
        type: "resource",
        uri: resource.uri,
        ...(typeof resource.mimeType === "string" ? { mimeType: resource.mimeType } : {}),
        ...(typeof resource.text === "string" ? { text: resource.text } : {}),
        ...(typeof resource.blob === "string" ? { blob: resource.blob } : {}),
      };
    }
  }
  if (item.type === "resource_link" && typeof item.uri === "string") {
    return {
      type: "resource_link",
      uri: item.uri,
      ...(typeof item.name === "string" ? { name: item.name } : {}),
      ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {}),
    };
  }
  return { type: "other" };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
