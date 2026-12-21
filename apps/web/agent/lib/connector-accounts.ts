import { listConnectionAccounts } from "@waka/db";

// An external requester or scheduled team task has no personal account owner.
export async function chatConnectionAccounts(orgId: string, userId: string | null, personalOnly = false, provider?: string) {
  if (personalOnly && !userId) return [];
  const accounts = await listConnectionAccounts(orgId, provider, userId);
  return personalOnly ? accounts.filter(account => account.scope === "personal") : accounts;
}
