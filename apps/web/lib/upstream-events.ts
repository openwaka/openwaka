import { OomolConnectorError } from "@waka/connector-client";

import { logEvent } from "./event-log";
import { PlaidError } from "./plaid/client";

export type UpstreamFailureReason = "auth" | "quota" | "rate_limit" | "timeout" | "server_error" | "network";

export function upstreamStatusReason(status: unknown): UpstreamFailureReason | undefined {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  if (typeof status === "number" && status >= 500 && status < 600) return "server_error";
}

export function logOomolFailure(error: unknown, orgId?: string, signal?: AbortSignal) {
  if (signal?.aborted || !(error instanceof OomolConnectorError)) return;
  const code = error.errorCode;
  if (["connected_account_not_found", "credential_expired", "scope_missing", "invalid_input", "policy_denied", "identity_mismatch"].includes(code)) return;
  let reason = upstreamStatusReason(error.upstreamStatus);
  if (code === "network") reason = "network";
  if (code === "timeout" || code === "proxy_upstream_timeout") reason = "timeout";
  if (code === "insufficient_credit") reason = "quota";
  if (code === "rate_limited") reason = "rate_limit";
  if (code === "unauthorized") reason = "auth";
  if (reason) logEvent("upstream.failed", { provider: error instanceof PlaidError ? "plaid" : "oomol", org_id: orgId, reason }, "ERROR");
}
