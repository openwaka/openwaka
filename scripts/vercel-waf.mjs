#!/usr/bin/env node
/**
 * Account endpoint rate limits for Vercel WAF. See docs/auth-and-teams.md#rate-limiting-and-bot-protection.
 *
 * Set VERCEL_PROJECT_ID to the target project ID. For a team project, set VERCEL_TEAM_SLUG.
 * Run node scripts/vercel-waf.mjs to print the changes, or add --apply to apply and verify them.
 *
 * The script adds missing rules and updates changed rules by name from WAKA_RULES.
 * It authenticates using VERCEL_TOKEN or the local Vercel CLI login.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const API = "https://api.vercel.com";

/** SIGN_IN_CODE_EMAIL_RULE_ID in apps/web/lib/auth/sign-in-code-limit.ts passes this ID to checkRateLimit. */
export const SIGN_IN_CODE_EMAIL_RULE_ID = "sign-in-code-email";

const AUTH = "/api/auth";
const SEND_CODE = `${AUTH}/email-otp/send-verification-otp`;
const REQUEST_EMAIL_CHANGE = `${AUTH}/email-otp/request-email-change`;
const VERIFY_CODE = `${AUTH}/sign-in/email-otp`;
const INVITE_MEMBER = `${AUTH}/organization/invite-member`;
const GET_SESSION = `${AUTH}/get-session`;
const UPGRADE_SUBSCRIPTION = `${AUTH}/subscription/upgrade`;

const path_ = (op, value, neg) => ({ type: "path", op, value, ...(neg ? { neg: true } : {}) });

/**
 * When the limit is exceeded, Vercel returns a plain-text 429 Too Many Requests before the function runs.
 * keys selects the bucket: ip uses the client IP and header:<name> uses the value of that request header.
 */
function rateLimitRule(name, description, conditions, { window, limit, keys = ["ip"] }) {
  return {
    name,
    description,
    active: true,
    conditionGroup: [{ conditions }],
    action: {
      mitigate: {
        action: "rate_limit",
        rateLimit: { algo: "fixed_window", window, limit, keys, action: "rate_limit" },
      },
    },
  };
}

/**
 * Each rule covers a distinct path so each request counts against one IP bucket.
 * Windows are in seconds. Enterprise allows ten seconds through one hour.
 */
export const WAKA_RULES = [
  rateLimitRule(
    "waka-auth-send-code",
    "Per IP: sign-in code emails (each request sends one)",
    [path_("inc", [SEND_CODE, REQUEST_EMAIL_CHANGE])],
    { window: 600, limit: 5 },
  ),
  rateLimitRule(
    "waka-auth-verify-code",
    "Per IP: sign-in code guesses (each code also allows only 3 attempts)",
    [path_("eq", VERIFY_CODE)],
    { window: 60, limit: 10 },
  ),
  rateLimitRule(
    "waka-auth-invite-member",
    "Per IP: single team invitations and resends",
    [path_("eq", INVITE_MEMBER)],
    { window: 600, limit: 20 },
  ),
  rateLimitRule(
    "waka-org-invite-batch",
    "Per IP: batch team invitations",
    [path_("pre", "/api/orgs/"), path_("suf", "/invitations/batch")],
    { window: 600, limit: 20 },
  ),
  rateLimitRule(
    "waka-org-promotion-check",
    "Per IP: promotion code previews (code guesses)",
    [path_("pre", "/api/orgs/"), path_("suf", "/billing/promotion")],
    { window: 600, limit: 30 },
  ),
  rateLimitRule(
    "waka-voice-input",
    "Per IP: voice recordings to transcribe (each request pays a speech model)",
    [path_("eq", "/api/me/voice")],
    { window: 600, limit: 60 },
  ),
  rateLimitRule(
    "waka-auth-subscription-upgrade",
    "Per IP: subscription checkout and plan changes (checkout also answers whether a code works)",
    [path_("eq", UPGRADE_SUBSCRIPTION)],
    { window: 600, limit: 30 },
  ),
  rateLimitRule(
    "waka-auth-third-party-sign-in",
    "Per IP: third-party sign-in (Google, Slack, Microsoft Teams, Apple, AIsa)",
    [path_("pre", `${AUTH}/sign-in/`), path_("eq", VERIFY_CODE, true)],
    { window: 10, limit: 3 },
  ),
  rateLimitRule(
    "waka-auth-other",
    "Per IP: every other account endpoint (get-session is not limited)",
    [path_("pre", `${AUTH}/`), path_("pre", `${AUTH}/sign-in/`, true), path_("inc", [SEND_CODE, REQUEST_EMAIL_CHANGE, INVITE_MEMBER, GET_SESSION, UPGRADE_SUBSCRIPTION], true)],
    { window: 10, limit: 100 },
  ),
  rateLimitRule(
    "waka-sign-in-code-email",
    "Per email (HMAC key from the app via @vercel/firewall checkRateLimit): sign-in codes",
    [{ type: "rate_limit_api_id", op: "eq", value: SIGN_IN_CODE_EMAIL_RULE_ID }],
    // checkRateLimit puts rateLimitKey in this header. Bucketing by IP would group all email addresses under the function's IP.
    { window: 3600, limit: 5, keys: ["header:x-vercel-rate-limit-key"] },
  ),
  rateLimitRule(
    "waka-early-access-email",
    "Per email (HMAC key): early access applications",
    [{ type: "rate_limit_api_id", op: "eq", value: "early-access-email" }],
    { window: 3600, limit: 5, keys: ["header:x-vercel-rate-limit-key"] },
  ),
  rateLimitRule(
    "waka-early-access-ip",
    "Per IP: early access applications",
    [path_("eq", "/api/early-access/apply")],
    { window: 600, limit: 5 },
  ),
];

/** Compare rule content (name, description, enabled state, conditions and action), ignoring Vercel-added fields such as id and valid. */
function ruleContent(rule) {
  const conditionGroup = (rule.conditionGroup ?? []).map((group) => ({
    conditions: (group.conditions ?? []).map(({ type, op, value, key, neg }) => ({
      type,
      op,
      value,
      ...(key !== undefined && key !== null ? { key } : {}),
      ...(neg ? { neg: true } : {}),
    })),
  }));
  const mitigate = rule.action?.mitigate ?? {};
  const rateLimit = mitigate.rateLimit
    ? {
        algo: mitigate.rateLimit.algo,
        window: mitigate.rateLimit.window,
        limit: mitigate.rateLimit.limit,
        keys: [...(mitigate.rateLimit.keys ?? [])],
        action: mitigate.rateLimit.action ?? null,
      }
    : null;
  return JSON.stringify({
    name: rule.name,
    description: rule.description ?? "",
    active: Boolean(rule.active),
    conditionGroup,
    action: { mitigate: { action: mitigate.action, rateLimit } },
  });
}

/**
 * Compare live rules with WAKA_RULES by name to determine the required changes. Reject duplicate live names
 * because the update target is ambiguous.
 * @returns {Array<{ op: "insert" | "update" | "keep", rule: object, id?: string }>}
 */
export function planRules(currentRules, wanted = WAKA_RULES) {
  return wanted.map((rule) => {
    const matches = currentRules.filter((current) => current.name === rule.name);
    if (matches.length > 1) throw new Error(`more than one firewall rule is named ${rule.name}; remove the duplicates first`);
    const [current] = matches;
    if (!current) return { op: "insert", rule };
    if (ruleContent(current) === ruleContent(rule)) return { op: "keep", rule, id: current.id };
    return { op: "update", rule, id: current.id };
  });
}

/** PATCH request body for a rule change. */
export function patchBody(change) {
  if (change.op === "insert") return { action: "rules.insert", id: null, value: change.rule };
  if (change.op === "update") return { action: "rules.update", id: change.id, value: change.rule };
  return null;
}

function vercelToken() {
  if (process.env.VERCEL_TOKEN) return process.env.VERCEL_TOKEN;
  const candidates = [
    path.join(os.homedir(), "Library/Application Support/com.vercel.cli/auth.json"),
    path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local/share"), "com.vercel.cli/auth.json"),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const token = JSON.parse(fs.readFileSync(file, "utf8")).token;
      if (token) return token;
    }
  }
  throw new Error("no Vercel token: set VERCEL_TOKEN or run `vercel login`");
}

function firewallClient(token, { projectId, teamSlug }) {
  return async (method, pathname, body) => {
    const url = new URL(pathname, API);
    url.searchParams.set("projectId", projectId);
    if (teamSlug) url.searchParams.set("slug", teamSlug);
    const response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) : null;
    return { status: response.status, json };
  };
}

/** Active remote configuration, or null if the project has no firewall configuration yet. */
async function activeConfig(call) {
  const { status, json } = await call("GET", "/v1/security/firewall/config/active");
  if (status === 404) return null;
  if (status !== 200) throw new Error(`read firewall config: HTTP ${status} ${JSON.stringify(json?.error ?? json)}`);
  return json;
}

function describe(change) {
  const limit = change.rule.action.mitigate.rateLimit;
  return `${change.op.padEnd(6)} ${change.rule.name} (${limit.limit} per ${limit.window}s)`;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const projectId = process.env.VERCEL_PROJECT_ID?.trim();
  const teamSlug = process.env.VERCEL_TEAM_SLUG?.trim();
  if (!projectId) throw new Error("Set VERCEL_PROJECT_ID to the target Vercel project ID.");
  const call = firewallClient(vercelToken(), { projectId, teamSlug });
  const config = await activeConfig(call);
  const plan = planRules(config?.rules ?? []);
  console.log(`project ${projectId}${teamSlug ? ` (team ${teamSlug})` : ""}, firewall config ${config ? `version ${config.version}` : "not created yet"}`);
  for (const change of plan) console.log(`  ${describe(change)}`);
  const others = (config?.rules ?? []).filter((rule) => !WAKA_RULES.some((wanted) => wanted.name === rule.name));
  if (others.length > 0) console.log(`  other rules left as they are: ${others.map((rule) => rule.name).join(", ")}`);

  const changes = plan.filter((change) => change.op !== "keep");
  if (!apply) {
    console.log(changes.length === 0 ? "up to date" : "dry run: pass --apply to write these changes");
    return;
  }
  if (!config) {
    // With no configuration to PATCH, first create one containing only our rules.
    const { status, json } = await call("PUT", "/v1/security/firewall/config", {
      firewallEnabled: true,
      rules: WAKA_RULES,
    });
    if (status !== 200) throw new Error(`create firewall config: HTTP ${status} ${JSON.stringify(json?.error ?? json)}`);
  } else {
    if (!config.firewallEnabled) {
      const { status, json } = await call("PATCH", "/v1/security/firewall/config", { action: "firewallEnabled", value: true });
      if (status !== 200) throw new Error(`enable firewall: HTTP ${status} ${JSON.stringify(json?.error ?? json)}`);
    }
    for (const change of changes) {
      const { status, json } = await call("PATCH", "/v1/security/firewall/config", patchBody(change));
      if (status !== 200) throw new Error(`${change.op} ${change.rule.name}: HTTP ${status} ${JSON.stringify(json?.error ?? json)}`);
    }
  }

  const after = await activeConfig(call);
  const left = planRules(after?.rules ?? []).filter((change) => change.op !== "keep");
  if (!after?.firewallEnabled || left.length > 0) {
    throw new Error(`firewall config did not take: ${left.map(describe).join("; ") || "firewall disabled"}`);
  }
  const invalid = after.rules.filter((rule) => WAKA_RULES.some((wanted) => wanted.name === rule.name) && rule.valid === false);
  if (invalid.length > 0) {
    throw new Error(`invalid rules: ${invalid.map((rule) => `${rule.name} ${JSON.stringify(rule.validationErrors)}`).join("; ")}`);
  }
  console.log(`applied: firewall config version ${after.version}, ${WAKA_RULES.length} waka rules active`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
