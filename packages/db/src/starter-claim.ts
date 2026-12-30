import { createHmac } from "node:crypto";
import disposableDomains from "disposable-email-domains/index.json" with { type: "json" };
import wildcardDisposableDomains from "disposable-email-domains/wildcard.json" with { type: "json" };

import { databaseSecret } from "./deployment-secret";
import { isPlaceholderEmail } from "./placeholder-email";

type StarterClaimAccount = { providerId: string; accountId: string };

type StarterClaimIdentityInput = {
  email?: string | null;
  emailVerified?: boolean;
  accounts?: readonly StarterClaimAccount[];
};

/**
 * The addresses Sign in with Apple gives people who hide theirs: the newer form first. Neither can
 * show that the person already has an account under their own.
 */
export const APPLE_RELAY_DOMAINS = ["private.icloud.com", "privaterelay.appleid.com"] as const;

const BLOCKED_ALIAS_DOMAINS = [
  ...APPLE_RELAY_DOMAINS,
  "simplelogin.com", "simplelogin.co", "simplelogin.fr", "simplelogin.io", "aleeas.com", "dralias.com",
  "8alias.com", "8shield.net", "slmail.me", "slmails.com", "silomails.com", "passmail.net", "passmail.com",
  "passinbox.com", "passfwd.com", "anonaddy.me", "addy.io", "mozmail.com", "duck.com", "guerrillamail.com",
  "mailinator.com", "tempmail.com", "10minutemail.com", "yopmail.com",
];

/** Public suffixes mistakenly listed in upstream disposable lists that must never block subdomains (e.g. Polish universities). */
const EXCLUDED_PUBLIC_SUFFIXES: ReadonlySet<string> = new Set(["edu.pl"]);

const BLOCKED_STARTER_DOMAIN_SET: ReadonlySet<string> = new Set([
  ...BLOCKED_ALIAS_DOMAINS,
  ...disposableDomains.map((domain) => domain.toLowerCase()),
  ...wildcardDisposableDomains.map((domain) => domain.toLowerCase()),
].filter((domain) => !EXCLUDED_PUBLIC_SUFFIXES.has(domain)));

function domainMatchesSet(host: string, blocked: ReadonlySet<string>): boolean {
  let candidate = host;
  while (candidate.includes(".")) {
    if (blocked.has(candidate)) return true;
    const dot = candidate.indexOf(".");
    candidate = candidate.slice(dot + 1);
  }
  return false;
}

export function isBlockedStarterEmailDomain(email: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!email?.includes("@")) return false;
  const domain = email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();
  if (!domain.includes(".")) return false;
  if (domainMatchesSet(domain, BLOCKED_STARTER_DOMAIN_SET)) return true;
  const rawExtra = env.WAKA_BLOCKED_STARTER_EMAIL_DOMAINS?.trim();
  if (!rawExtra) return false;
  const extraSet = new Set(rawExtra.toLowerCase().split(",").map(item => item.trim()).filter(Boolean));
  return extraSet.size > 0 && domainMatchesSet(domain, extraSet);
}

const DEV_FALLBACK_SECRET = "openwaka-dev-starter-claim-secret";

/**
 * Resolve the active HMAC key (primary) and any previous rotation keys (for lookup only).
 * Production deployments require an explicit secret (`WAKA_STARTER_CLAIM_SECRET`, `BETTER_AUTH_SECRET`,
 * or a strong `DATABASE_URL` password via HKDF) and never fall back to a static dev key.
 */
export function resolveStarterClaimSecrets(env: NodeJS.ProcessEnv = process.env): { primary: string; lookup: string[] } {
  const explicit = env.WAKA_STARTER_CLAIM_SECRET?.trim();
  const authSecret = env.BETTER_AUTH_SECRET?.trim();
  const derived = databaseSecret("starter-credit-claim", env);
  const isProd = env.VERCEL === "1" || env.NODE_ENV === "production";
  const primary = explicit || authSecret || derived || (!isProd ? DEV_FALLBACK_SECRET : "");
  if (!primary) {
    throw new Error("Starter credit claim secret is unavailable. Set WAKA_STARTER_CLAIM_SECRET or BETTER_AUTH_SECRET.");
  }
  const previous = (env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  // During key migration from BETTER_AUTH_SECRET / derived to WAKA_STARTER_CLAIM_SECRET, check fallback keys on lookup too.
  const lookup = [...new Set([primary, ...previous, ...(explicit && authSecret ? [authSecret] : []), ...(explicit && derived ? [derived] : [])])];
  return { primary, lookup };
}

/**
 * Extract canonical verified real identity subjects for starter-credit deduplication.
 * Placeholder accounts (`@slack.invalid`, `@whatsapp.invalid`), unverified emails, and password-only
 * `credential` account rows are excluded.
 *
 * For Gmail / Googlemail addresses, both the raw address (preserving matches against legacy hashes) and
 * the canonical dot/plus-normalized `gmail.com` address are emitted so dot and `+tag` aliases share one claim.
 */
export function starterClaimSubjects(input: StarterClaimIdentityInput): string[] {
  const subjects = new Set<string>();
  const email = input.email?.trim().toLowerCase();
  if (input.emailVerified === true && email && !isPlaceholderEmail(email)) {
    subjects.add(`email:${email}`);
    const at = email.lastIndexOf("@");
    if (at > 0) {
      const local = email.slice(0, at);
      const domain = email.slice(at + 1);
      if (domain === "gmail.com" || domain === "googlemail.com") {
        const plus = local.indexOf("+");
        const withoutPlus = plus === -1 ? local : local.slice(0, plus);
        if (plus !== -1 && withoutPlus.length > 0) {
          subjects.add(`email:${withoutPlus}@${domain}`);
        }
        const canonicalLocal = withoutPlus.replaceAll(".", "");
        if (canonicalLocal.length > 0) {
          subjects.add(`email:${canonicalLocal}@gmail.com`);
        }
      }
    }
  }
  for (const account of input.accounts ?? []) {
    const provider = account.providerId.trim().toLowerCase();
    const accountId = account.accountId.trim();
    if (!provider || !accountId || provider === "credential") continue;
    subjects.add(`oauth:${provider}:${accountId}`);
  }
  return [...subjects].sort();
}

function hmacSubject(secret: string, subject: string): string {
  return createHmac("sha256", secret).update(`openwaka:starter-claim:v1:${subject}`).digest("hex");
}

/** Primary write digests and all lookup digests (across active + rotation secrets) for a user's verified identities. */
export function starterClaimHashes(input: StarterClaimIdentityInput, env: NodeJS.ProcessEnv = process.env) {
  return starterSubjectHashes(starterClaimSubjects(input), env);
}

/** The digest to write for each subject, in the same order, and every digest under which an earlier claim may be stored. */
export function starterSubjectHashes(
  subjects: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { primaryHashes: string[]; lookupHashes: string[] } {
  if (subjects.length === 0) return { primaryHashes: [], lookupHashes: [] };
  const { primary, lookup } = resolveStarterClaimSecrets(env);
  const primaryHashes = subjects.map((subject) => hmacSubject(primary, subject));
  const lookupSet = new Set<string>(primaryHashes);
  for (const secret of lookup) {
    if (secret === primary) continue;
    for (const subject of subjects) lookupSet.add(hmacSubject(secret, subject));
  }
  return { primaryHashes, lookupHashes: [...lookupSet] };
}
