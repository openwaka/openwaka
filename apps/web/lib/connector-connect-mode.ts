import type { CustomOAuthClient, ServiceDetail } from "@waka/connector-client";
import { maskedOAuthSecret } from "./connector-oauth-scopes";

const VALUE_MAX = 4096;
const ARRAY_MAX = 32;
const FIELD_KEY_RE = /^[A-Za-z0-9_]{1,64}$/;
export const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_]{0,63}$/;

export type CatalogConnectMode = "oauth" | "api_key" | "custom" | "setup_required" | "unavailable";

export type ChatConnectMode = "oauth" | "web_only" | "unsupported";

type CatalogFieldInputType = "text" | "password" | "textarea" | "json" | "string_array";

export type CatalogClientConfigField = {
  key: string;
  label: string | null;
  description: string | null;
  location: "extra" | "secretExtra";
  inputType: CatalogFieldInputType;
  required: boolean;
  connectOnly: boolean;
  secret: boolean;
  defaultValue: string | string[] | null;
  placeholder: string | null;
  minLength: number | null;
  maxLength: number | null;
  minItems: number | null;
  maxItems: number | null;
};

const INPUT_TYPES = new Set<CatalogFieldInputType>(["text", "password", "textarea", "json", "string_array"]);

function readBound(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readFieldDefault(value: unknown, inputType: CatalogFieldInputType, secret: boolean): string | string[] | null {
  if (secret) return null;
  if (inputType === "string_array") {
    if (!Array.isArray(value)) return null;
    const items = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
    return items.length > 0 ? items : null;
  }
  return typeof value === "string" ? value : null;
}

/** A malformed declaration must never turn into permission to configure an app without that field. */
function parseClientConfigFields(config: ServiceDetail["oauthClientConfig"] | undefined): CatalogClientConfigField[] | null {
  const raw = config?.clientConfigFields;
  if (raw == null) return [];
  if (!Array.isArray(raw)) return null;
  const fields: CatalogClientConfigField[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    const key = typeof row.key === "string" ? row.key : "";
    const location = row.location;
    if (location !== "extra" && location !== "secretExtra") return null;
    if (!FIELD_KEY_RE.test(key) || key === "__proto__" || fields.some((field) => field.key === key)) return null;
    if (row.connectOnly !== undefined && typeof row.connectOnly !== "boolean") return null;
    if (row.required !== undefined && typeof row.required !== "boolean") return null;
    const defaultType = location === "secretExtra" ? "password" : "text";
    const inputType = row.inputType === undefined ? defaultType : row.inputType as CatalogFieldInputType;
    if (!INPUT_TYPES.has(inputType) || (location === "secretExtra" && inputType === "string_array")) return null;
    const secret = location === "secretExtra" || inputType === "password";
    fields.push({
      key,
      label: typeof row.label === "string" ? row.label : null,
      description: typeof row.description === "string" ? row.description : null,
      location,
      inputType,
      required: row.required === true,
      connectOnly: row.connectOnly === true,
      secret,
      defaultValue: readFieldDefault(row.defaultValue, inputType, secret),
      placeholder: typeof row.placeholder === "string" ? row.placeholder : null,
      minLength: readBound(row.minLength),
      maxLength: readBound(row.maxLength),
      minItems: readBound(row.minItems),
      maxItems: readBound(row.maxItems),
    });
  }
  return fields;
}

export function readClientConfigFields(config: ServiceDetail["oauthClientConfig"] | undefined): CatalogClientConfigField[] {
  return parseClientConfigFields(config) ?? [];
}

/** Hosted clients can use platform defaults for optional fields. */
export function oauthClientReady(oauth: ServiceDetail["oauthClientConfig"] | null | undefined): boolean {
  if (!oauth?.configured) return false;
  if (oauth.clientConfigPolicy !== "default_only") return false;
  return parseClientConfigFields(oauth)?.every((field) => !field.required) ?? false;
}

/** Secret fields never carry a default, so a required sign-in value without a non-empty default must come from the person. */
function connectDefault(field: CatalogClientConfigField): string | string[] | null {
  if (!field.connectOnly || !field.required) return null;
  return Array.isArray(field.defaultValue) ? field.defaultValue : field.defaultValue?.trim() || null;
}

/** null means app setup is unsupported. An empty array means only standard credentials are needed. */
export function appClientConfigFields(detail: ServiceDetail): CatalogClientConfigField[] | null {
  if (!detail.authTypes.includes("oauth2")) return null;
  const fields = parseClientConfigFields(detail.oauthClientConfig);
  if (!fields || fields.some((field) => field.connectOnly && field.required && connectDefault(field) === null)) return null;
  return fields.filter((field) => !field.connectOnly);
}

/** The `extra` values a sign-in sends: the defaults of required connect-only fields. Optional ones keep the provider's defaults. */
export function connectOnlyDefaults(detail: ServiceDetail): Record<string, string | string[]> {
  const values: Record<string, string | string[]> = {};
  for (const field of readClientConfigFields(detail.oauthClientConfig)) {
    const value = connectDefault(field);
    if (value !== null) values[field.key] = value;
  }
  return values;
}

export function canConfigureOAuth(detail: ServiceDetail): boolean {
  return appClientConfigFields(detail) !== null;
}

type OAuthFieldValues = Pick<CustomOAuthClient, "extra" | "secretExtra">;

/** Validate the same wire shape in the form and on the server, before replacing any existing app. */
export function normalizeOAuthFields(fields: CatalogClientConfigField[], body: Record<string, unknown>):
  | { ok: true; values: OAuthFieldValues }
  | { ok: false; error: "invalid_input" | "oauth_client_secret_masked"; field?: CatalogClientConfigField } {
  const invalid = { ok: false, error: "invalid_input" } as const;
  const values: OAuthFieldValues = {};
  for (const location of ["extra", "secretExtra"] as const) {
    const bucket = body[location] === undefined ? {} : body[location];
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) return invalid;
    const declared = fields.filter((field) => field.location === location);
    if (Object.keys(bucket).some((key) => !declared.some((field) => field.key === key))) return invalid;
    for (const field of declared) {
      const { key, inputType } = field;
      const value = Object.hasOwn(bucket, key) ? (bucket as Record<string, unknown>)[key] : undefined;
      const fail = { ...invalid, field };
      if (value === undefined) {
        if (field.required) return fail;
        continue;
      }
      const maxLength = Math.min(VALUE_MAX, field.maxLength ?? VALUE_MAX);
      const validLength = (text: string) => text.length >= (field.minLength ?? 0) && text.length <= maxLength;
      if (inputType === "string_array") {
        if (location !== "extra" || !Array.isArray(value) || !value.every((item) => typeof item === "string")) return fail;
        const items = value.map((item) => item.trim()).filter(Boolean);
        if (!items.length && !field.required) continue;
        const maxItems = Math.min(ARRAY_MAX, field.maxItems ?? ARRAY_MAX);
        if (!items.length || items.length < (field.minItems ?? 0) || items.length > maxItems || !items.every(validLength)) return fail;
        (values.extra ??= {})[key] = items;
        continue;
      }
      if (typeof value !== "string") return fail;
      const text = value.trim();
      if (!text && !field.required) continue;
      if (field.secret && maskedOAuthSecret(text)) return { ok: false, error: "oauth_client_secret_masked", field };
      if (!text || !validLength(text)) return fail;
      if (inputType === "json") {
        try { JSON.parse(text); } catch { return fail; }
      }
      (values[location] ??= {})[key] = text;
    }
  }
  return { ok: true, values };
}

export function connectModes(detail: ServiceDetail): CatalogConnectMode[] {
  const modes: CatalogConnectMode[] = [];
  if (detail.authTypes.includes("oauth2")) {
    modes.push(oauthClientReady(detail.oauthClientConfig) ? "oauth" : "setup_required");
  }
  if (detail.authTypes.includes("api_key")) modes.push("api_key");
  if (detail.authTypes.includes("custom_credential")) modes.push("custom");
  if (modes.length === 0) modes.push("unavailable");
  return modes;
}

/**
 * Shared availability rule for chat connect links and the Integrations page:
 * - oauth: can start OAuth directly from a chat link (system OAuth, the deployment's app or an existing team OAuth app)
 * - web_only: visible on Integrations (API key, custom credentials, or configurable team OAuth)
 * - unsupported: hidden from Integrations and cannot be connected yet
 */
export function resolveChatConnectMode(detail: ServiceDetail, hasOAuthApp: boolean): ChatConnectMode {
  const modes = connectModes(detail);
  if (modes.includes("oauth") || hasOAuthApp) return "oauth";
  if (modes.some((mode) => mode === "api_key" || mode === "custom") || canConfigureOAuth(detail)) return "web_only";
  return "unsupported";
}
