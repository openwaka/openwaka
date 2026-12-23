// When Better Auth refuses to link automatically, the callback query is account_not_linked (the original
// "account not linked" with underscores for spaces). Google, AIsa, Slack and Microsoft failure callbacks return to the original page and
// pick their copy by via=; the raw error code is never shown.

const NOT_LINKED_CODES = new Set(["account_not_linked", "account not linked"]);

export type SocialLoginProvider = "google" | "aisa" | "slack" | "microsoft";

export type SocialCallbackErrorKey = "loginErrorAccountNotLinked" | "loginErrorGoogle" | "loginErrorAisa" | "loginErrorSlack" | "loginErrorTeams";

export const SOCIAL_SIGN_IN_ERRORS = {
  google: "loginErrorGoogle", aisa: "loginErrorAisa", slack: "loginErrorSlack", microsoft: "loginErrorTeams",
} as const satisfies Record<SocialLoginProvider, SocialCallbackErrorKey>;

export function mapGoogleCallbackError(
  code: string | null | undefined,
  provider: SocialLoginProvider = "google",
): SocialCallbackErrorKey | null {
  if (!code) return null;
  if (NOT_LINKED_CODES.has(code)) return "loginErrorAccountNotLinked";
  return SOCIAL_SIGN_IN_ERRORS[provider];
}

export function callbackProvider(via: string | null | undefined): SocialLoginProvider {
  return via === "aisa" || via === "slack" || via === "microsoft" ? via : "google";
}
