import { createHmac } from "node:crypto";
import { mcpFetch, redactMcpSecrets } from "@waka/connector-client/mcp";
import { openChannelSecret, type CustomApi } from "@waka/db";
import { z } from "zod";
import { checkedBase, credentialsSchema } from "../../lib/api/custom-api-config";

export const callSchema = z.object({
  path: z.string().max(2048).describe("Relative endpoint under the configured base path. No host, query or fragment."),
  query: z.record(z.string(), z.string()).optional().describe("Non-secret query parameters."),
  body: z.string().max(65536).optional().describe("JSON request body, omitted for GET. Authentication is automatic."),
}).strict();
export type ApiCall = z.infer<typeof callSchema>;

export function targetUrl(baseUrl: string, path: string) {
  const base = checkedBase(baseUrl);
  if (!base || /^\/{2}|^\/?[a-z][a-z0-9+.-]*:|[\\?#\s]|%(?:25|2e|2f|5c|00)/i.test(path) ||
      /(^|\/)\.\.?(\/|$)/.test(path) || /\p{Cc}/u.test(path)) throw new Error("Invalid API path.");
  if (!path || path === "/") return base;
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const url = new URL(path.replace(/^\//, ""), base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error("Invalid API path.");
  return url;
}

function secretForms(value: string) {
  return [value, encodeURIComponent(value), new URLSearchParams({ k: value }).toString().slice(2),
    JSON.stringify(value).slice(1, -1), Buffer.from(value).toString("base64")];
}

// Never send response headers, transport errors, credentials or unredacted content to Eve.
export async function sendApiRequest(api: CustomApi, method: string, input: ApiCall, signal?: AbortSignal, fetchImpl?: typeof fetch) {
  const url = targetUrl(api.baseUrl, input.path);
  if (method === "GET" && input.body !== undefined) throw new Error("GET cannot include a body.");
  for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, value);
  const headers: Record<string, string> = {};
  if (input.body !== undefined) {
    try { JSON.parse(input.body); } catch { throw new Error("A valid JSON body is required."); }
    headers["Content-Type"] = "application/json";
  }
  try {
    const { username, secret } = credentialsSchema.parse(JSON.parse(openChannelSecret(api.credentialsSealed!)));
    const { authMeta: meta } = api;
    const secrets = [secret];
    switch (api.authType) {
      case "bearer": headers.Authorization = "Bearer " + secret; break;
      case "api_key_header": headers[meta.headerName] = secret; break;
      case "api_key_query": url.searchParams.set(meta.queryParam, secret); break;
      case "basic": {
        const pair = username + ":" + secret;
        secrets.push(username!, pair, Buffer.from(pair).toString("base64"));
        headers.Authorization = "Basic " + Buffer.from(pair).toString("base64");
        break;
      }
      case "hmac": headers[meta.hmacHeader] = createHmac(meta.hmacAlgorithm, secret).update(input.body ?? "").digest("hex"); break;
    }
    secrets.push(...Object.values(headers));
    const send = mcpFetch({ signal, timeoutMs: 20_000, maxResponseBytes: 65536, fetchImpl });
    const response = await send(url, { method, headers, body: input.body, redirect: "error" });
    const text = await response.text();
    const redactions = [...new Set(secrets.flatMap(secretForms))];
    let content = text;
    // Normalize escaped JSON strings before removing echoed credentials.
    try { content = JSON.stringify(JSON.parse(text)); } catch { /* Plain text. */ }
    return { ok: response.ok, status: response.status, body: redactMcpSecrets(content, redactions), untrusted: true };
  } catch {
    throw new Error("Custom API request failed or exceeded its limit. The outcome is unknown. Do not retry automatically.");
  }
}
