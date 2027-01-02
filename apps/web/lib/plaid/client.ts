import { asRecord, asString, linkDeadline, OomolConnectorError, readBoundedText } from "@waka/connector-client";

const HOSTS = { sandbox: "https://sandbox.plaid.com", production: "https://production.plaid.com" };
const API_VERSION = "2020-09-14";
// A real-time balance usually takes seconds, but Plaid documents 30 seconds and more.
const TIMEOUT_MS = 60_000;
const MAX_BYTES = 5 * 1024 * 1024;

export type PlaidConfig = { clientId: string; secret: string; environment: keyof typeof HOSTS };

/** Null unless all three variables are set, so a deployment without them has no bank connections. */
export function plaidConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PlaidConfig | null {
  const clientId = env.PLAID_CLIENT_ID?.trim(), secret = env.PLAID_SECRET?.trim(), environment = env.PLAID_ENV?.trim();
  return clientId && secret && (environment === "sandbox" || environment === "production") ? { clientId, secret, environment } : null;
}

/** Shares the connector error codes, so an expired bank sign-in gets the same reconnect link and email as any other account. */
export class PlaidError extends OomolConnectorError {}

/** What the person or the model can do about an error, by Plaid's error code. Plaid's own message is never passed on. */
const ERRORS: Record<string, [status: number, code: string, detail?: string]> = {
  ITEM_LOGIN_REQUIRED: [401, "credential_expired"],
  ACCESS_NOT_GRANTED: [401, "credential_expired"],
  ITEM_NOT_FOUND: [404, "connected_account_not_found"],
  INVALID_ACCESS_TOKEN: [404, "connected_account_not_found"],
  USER_PERMISSION_REVOKED: [404, "connected_account_not_found"],
  ITEM_LOCKED: [409, "provider_error", "The bank locked this sign-in. The person must unlock it at the bank first, then reconnect the account."],
  USER_SETUP_REQUIRED: [409, "provider_error", "The bank needs the person to finish something on its own website first. Then reconnect the account."],
  PRODUCT_NOT_READY: [409, "app_not_ready", "The bank was just connected and its transactions are still loading. Try again in a minute."],
  LAST_UPDATED_DATETIME_OUT_OF_RANGE: [502, "provider_error", "The bank has no recent balance for this account."],
};

function plaidError(status: number, body: Record<string, unknown> | null): PlaidError {
  const type = asString(body?.error_type) ?? "", name = asString(body?.error_code) ?? "";
  const known = Object.hasOwn(ERRORS, name) ? ERRORS[name] : undefined;
  const make = (httpStatus: number, code: string, detail?: string) => new PlaidError(httpStatus, code, "Plaid request failed.", detail, status);
  if (known) return make(...known);
  if (type === "RATE_LIMIT_EXCEEDED" || status === 429) {
    return make(429, "rate_limited", "Plaid limits how often one bank can be read. Do not retry now. Try again in a few minutes, or in an hour for balances.");
  }
  if (type === "INSTITUTION_ERROR") return make(502, "provider_error", "The bank is not answering right now. Try again later.");
  if (name === "INVALID_API_KEYS" || name === "UNAUTHORIZED_ENVIRONMENT") return make(503, "provider_not_configured");
  const detail = /^[A-Z][A-Z0-9_]{0,63}$/.test(name) ? `Plaid answered ${name}.` : undefined;
  return type === "INVALID_INPUT" || type === "INVALID_REQUEST" ? make(400, "invalid_input", detail) : make(502, "provider_error", detail);
}

export async function plaidRequest(
  config: PlaidConfig, path: string, body: Record<string, unknown>, options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const { signal, cancel } = linkDeadline(options.signal, options.timeoutMs ?? TIMEOUT_MS);
  try {
    const response = await fetch(HOSTS[config.environment] + path, {
      method: "POST",
      headers: {
        "content-type": "application/json", "Plaid-Version": API_VERSION,
        "PLAID-CLIENT-ID": config.clientId, "PLAID-SECRET": config.secret,
      },
      body: JSON.stringify(body), redirect: "error", signal,
    });
    const text = await readBoundedText(response, MAX_BYTES, signal);
    let payload: Record<string, unknown> | null = null;
    try { payload = asRecord(JSON.parse(text)); } catch { /* Handled as an invalid response below. */ }
    if (!response.ok) throw plaidError(response.status, payload);
    if (!payload) throw invalidResponse();
    return payload;
  } catch (error) {
    if (error instanceof PlaidError) throw error;
    if (error instanceof OomolConnectorError) throw new PlaidError(error.status, error.errorCode, error.message);
    // The original error can quote the request, which holds the access token.
    throw signal.aborted ? new PlaidError(504, "timeout", "Plaid request timed out.") : new PlaidError(502, "network", "Plaid could not be reached.");
  } finally {
    cancel();
  }
}

export function invalidResponse() {
  return new PlaidError(502, "invalid_response", "Plaid returned an unexpected response.");
}
