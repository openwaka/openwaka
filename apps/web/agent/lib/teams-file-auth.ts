import { createHash, createPrivateKey, randomUUID, X509Certificate } from "node:crypto";
import https from "node:https";
import { Readable } from "node:stream";
import { SignJWT } from "jose";

type FileRequest = {
  method: "GET" | "PUT";
  signal: AbortSignal;
  body?: Uint8Array;
  headers?: Record<string, string>;
};

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const sharePointHost = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+sharepoint\.com$/i;
const fallbackDeadline = Date.UTC(2027, 2, 1);
const requestHeaders = new Set(["content-length", "content-range", "content-type", "range"]);
const responseHeaders = ["content-length", "content-range", "content-type", "range"];

function fileTarget(url: string) {
  // Check the raw authority before WHATWG URL parsing normalizes ports and escapes.
  const match = /^https:\/\/([^/?#]+)(.*)$/i.exec(url);
  if (!match || /[^\x21-\x7e]|[\\#]/.test(url) || !sharePointHost.test(match[1]) || match[1].length > 253) {
    throw new Error("Invalid Teams file URL");
  }
  const parsed = new URL(url);
  const path = match[2].startsWith("/") ? match[2] : "/" + match[2];
  return { parsed, path };
}

export async function certificateToken(endpoint: string, scope: string, app: string, cert: string, key: string, signal: AbortSignal) {
  const thumbprint = createHash("sha256").update(new X509Certificate(cert).raw).digest("base64url");
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: "PS256", typ: "JWT", "x5t#S256": thumbprint })
    .setIssuer(app).setSubject(app).setAudience(endpoint).setJti(randomUUID())
    .setIssuedAt(now).setNotBefore(now).setExpirationTime(now + 300)
    .sign(createPrivateKey(key));
  const response = await fetch(endpoint, {
    method: "POST", signal, redirect: "error", cache: "no-store", credentials: "omit",
    body: new URLSearchParams({
      scope, client_id: app, grant_type: "client_credentials",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: assertion,
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Teams file authentication failed");
  }
  const token = await response.json();
  if (typeof token?.access_token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(token.access_token)) {
    throw new Error("Teams file authentication failed");
  }
  return { value: token.access_token as string, lifetime: Number(token.expires_in) };
}

// The fetch URL serializer escapes some characters in signed file URLs. Node's
// HTTPS transport accepts the original path and query without serializing them.
function rawRequest(hostname: string, path: string, init: FileRequest, headers: Headers): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path, method: init.method, signal: init.signal, headers: Object.fromEntries(headers) }, res => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 599) {
        res.destroy();
        reject(new Error("Invalid Teams file response"));
        return;
      }
      const headers = new Headers();
      for (const name of responseHeaders) {
        const value = res.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      if (status >= 300 || status === 204 || status === 205) {
        res.destroy();
        resolve(new Response(null, { status, headers }));
        return;
      }
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

function canUseTempAuth(url: URL, init: FileRequest) {
  return !init.signal.aborted && Date.now() < fallbackDeadline &&
    [...url.searchParams].some(([name, value]) => name.toLowerCase() === "tempauth" && value.trim() !== "");
}

export async function teamsFileRequest(url: string, tenantId: string, init: FileRequest): Promise<Response> {
  const { parsed, path } = fileTarget(url);
  if (!uuid.test(tenantId)) throw new Error("Invalid Teams file tenant");
  if (init.method !== "GET" && init.method !== "PUT") throw new Error("Invalid Teams file method");
  const headers = new Headers();
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    if (requestHeaders.has(name.toLowerCase())) {
      try { headers.set(name, value); } catch { throw new Error("Invalid Teams file headers"); }
    }
  }

  const app = process.env.TEAMS_APP_ID?.trim();
  const cert = process.env.TEAMS_FILE_CERTIFICATE?.trim();
  const key = process.env.TEAMS_FILE_PRIVATE_KEY?.trim();
  if (app && cert && key) {
    try {
      const endpoint = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
      headers.set("Authorization", "Bearer " + (await certificateToken(endpoint, parsed.origin + "/.default", app, cert, key, init.signal)).value);
    } catch {
      if (!canUseTempAuth(parsed, init)) throw new Error("Teams file authentication failed");
    }
  } else if (init.method !== "GET" || !canUseTempAuth(parsed, init)) {
    throw new Error("Teams file credential unavailable");
  }

  try {
    const response = parsed.href === url && !url.endsWith("?")
      ? await fetch(url, {
          method: init.method, signal: init.signal, headers, body: init.body as BodyInit | undefined,
          redirect: "error", credentials: "omit", cache: "no-store",
        })
      : await rawRequest(parsed.hostname, path, init, headers);
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new Error("Unexpected Teams file redirect");
    }
    // Never expose a signed response URL, upstream error body or diagnostic headers.
    const filtered = new Headers();
    for (const name of responseHeaders) {
      const value = response.headers.get(name);
      if (response.ok && value !== null) filtered.set(name, value);
    }
    if (!response.ok) await response.body?.cancel();
    return new Response(response.ok ? response.body : null, { status: response.status, headers: filtered });
  } catch {
    throw new Error("Teams file request failed");
  }
}
