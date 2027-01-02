import { z } from "zod";
import { maskNumbers } from "./document";

/** https://docs.asaas.com/docs/autenticação-1: each key works only on the API of its own environment. */
export const ASAAS_ENVIRONMENTS = {
  sandbox: { url: "https://api-sandbox.asaas.com/v3", keyPrefix: "$aact_hmlg_" },
  production: { url: "https://api.asaas.com/v3", keyPrefix: "$aact_prod_" },
} as const;
export type AsaasEnvironment = keyof typeof ASAAS_ENVIRONMENTS;
export type AsaasAccess = { environment: AsaasEnvironment; key: string };

const TIMEOUT_MS = 20_000;

/** `unknown`: a change may have taken effect. The message never holds the key, a CPF or CNPJ, or a request. */
export class AsaasError extends Error {
  constructor(message: string, readonly outcome: "failed" | "unknown", readonly httpStatus?: number, readonly code?: string) {
    super(message);
    this.name = "AsaasError";
  }
}

const errorBody = z.object({ errors: z.array(z.object({ code: z.string().nullish(), description: z.string().nullish() })).min(1) });

type Request = {
  method?: "GET" | "POST" | "DELETE";
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: Record<string, unknown>;
  signal?: AbortSignal;
};

export async function asaasRequest<T>({ environment, key }: AsaasAccess, schema: z.ZodType<T>, { method = "GET", path, query, body, signal }: Request): Promise<T> {
  const change = method !== "GET";
  const url = new URL(ASAAS_ENVIRONMENTS[environment].url + path);
  for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value));
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let status: number;
  let text: string;
  try {
    const response = await fetch(url, {
      method, redirect: "error", cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { access_token: key, accept: "application/json", "user-agent": "Waka", ...(body && { "content-type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    status = response.status;
    text = await response.text();
  } catch {
    // The cause can hold the URL, which carries a CPF or CNPJ in a search.
    throw new AsaasError("Asaas did not answer.", change ? "unknown" : "failed");
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (status < 200 || status >= 300) {
    const first = errorBody.safeParse(data).data?.errors[0];
    const detail = first?.description ? maskNumbers(first.description).slice(0, 300) : `HTTP ${status}`;
    throw new AsaasError(`Asaas refused the request: ${detail}`, change && (status >= 500 || status === 408) ? "unknown" : "failed", status, first?.code ?? undefined);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new AsaasError("Asaas sent an answer that Setall does not understand.", change ? "unknown" : "failed", status);
  return parsed.data;
}
