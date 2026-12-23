/**
 * Whether the person chose Cancel at Microsoft. Its consent page reports that as consent_required, the code it also uses when
 * the organization has not approved the app, so only the AADSTS65004 (user declined) description tells the two apart.
 */
export function microsoftCancelled(error: string | null, description: string | null): boolean {
  return error === "access_denied" || (error === "consent_required" && /^AADSTS65004\b/.test(description ?? ""));
}
