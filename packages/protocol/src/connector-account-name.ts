/** Same limit as ACCOUNT_LABEL_MAX in @waka/db; neither the pages nor the native client can import the database package. */
export const ACCOUNT_NAME_MAX = 40;

/**
 * The name that the web console and the native client propose for a new account. Private: the person's name (or email prefix) and the service,
 * as the server used to generate after sign-in. Team: "Team" and the service. English in every language, so one account
 * has the same name for everyone. Cut to the length limit.
 * A name in `taken` (the accounts this service already shows) gets the next free number, as the server numbers defaults.
 */
export function suggestAccountName(input: {
  scope: "personal" | "team";
  userName?: string | null;
  email?: string | null;
  service: string;
  taken?: readonly string[];
}): string {
  const person = input.userName?.trim() || input.email?.split("@")[0]?.trim();
  const name = input.scope === "team" ? `Team ${input.service}` : person ? `${person}'s ${input.service}` : input.service;
  const base = Array.from(name.replace(/\s+/g, " ").trim()).slice(0, ACCOUNT_NAME_MAX).join("");
  const taken = new Set(input.taken);
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = ` ${index}`;
    const candidate = `${Array.from(base).slice(0, ACCOUNT_NAME_MAX - suffix.length).join("")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}
