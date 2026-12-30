import { createHash, timingSafeEqual } from "node:crypto";

import type { PlatformError } from "../contracts/platform";
import {
  API_VERSIONS, LATEST_API_VERSION, WAKA_VERSION_HEADER, applyVersionTransforms, resolveApiVersion,
  type ApiVersion, type ApiVersionTransform,
} from "./versioning";

const transforms: Record<Exclude<ApiVersion, typeof API_VERSIONS[0]>, ApiVersionTransform> = {};

export function platformJson<T = PlatformError>(body: NoInfer<T>, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** The operator's token opens every platform route but one, which has its own: the service that sends applications can do nothing else. */
type PlatformToken = "WAKA_PLATFORM_API_TOKEN" | "WAKA_APPLICATIONS_TOKEN";

function requirePlatformToken(request: Request, name: PlatformToken): Response | undefined {
  const expected = process.env[name]?.trim();
  if (!expected) return platformJson({ error: "not_found" }, 404);

  const header = request.headers.get("authorization");
  const token = header?.match(/^Bearer +(\S+)$/i)?.[1];
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!token || !timingSafeEqual(digest(token), digest(expected))) {
    return platformJson({ error: "unauthorized" }, 401);
  }
}

function versionedResponse(response: Response, version: ApiVersion) {
  const result = new Response(response.body, response);
  result.headers.set(WAKA_VERSION_HEADER, version);
  const vary = result.headers.get("Vary")?.toLowerCase().split(",").map((field) => field.trim()) ?? [];
  if (!vary.includes("*") && !vary.includes(WAKA_VERSION_HEADER.toLowerCase())) result.headers.append("Vary", WAKA_VERSION_HEADER);
  return result;
}

export async function platformRequest(
  request: Request,
  handle: (context: { version: ApiVersion }) => Promise<Response>,
  enabled = true,
  token: PlatformToken = "WAKA_PLATFORM_API_TOKEN",
): Promise<Response> {
  if (!enabled) return platformJson({ error: "not_found" }, 404);
  const denied = requirePlatformToken(request, token);
  if (denied) return denied;

  const resolved = resolveApiVersion(request);
  if (!resolved.ok) {
    return versionedResponse(platformJson({
      error: "unsupported_api_version", requested: resolved.requested, supported: [...API_VERSIONS], latest: LATEST_API_VERSION,
    }, 400), LATEST_API_VERSION);
  }
  const { version } = resolved;
  try {
    let response = await handle({ version });
    if (version !== LATEST_API_VERSION && response.body && response.headers.get("Content-Type")?.startsWith("application/json")) {
      const payload: unknown = await response.json();
      response = Response.json(applyVersionTransforms(payload, version, transforms), response);
      response.headers.delete("Content-Length");
    }
    return versionedResponse(response, version);
  } catch (error) {
    console.error("[platform] Request failed", error instanceof Error ? error.name : "unknown");
    return versionedResponse(platformJson({ error: "internal_error" }, 500), version);
  }
}
