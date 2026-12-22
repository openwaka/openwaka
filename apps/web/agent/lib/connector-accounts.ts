import { listConnectionAccounts } from "@waka/db";

// An external requester or scheduled team task has no personal account owner.
// Without a userId only team accounts are listed. A room limited to personal accounts lists the requester's private ones,
// never an account shared with specific teammates: other people in the room could use it through them.
// External Slack channels can only see team accounts explicitly enabled for external channels,
// and respect the workspace-wide "Team accounts in Slack channels" switch (`personalOnly`).
export async function chatConnectionAccounts(
  orgId: string,
  userId: string | null,
  personalOnly = false,
  provider?: string,
  externalOnly = false,
) {
  if (externalOnly) {
    if (personalOnly) return [];
    const accounts = await listConnectionAccounts(orgId, provider, null);
    return accounts.filter((account) => account.scope === "team" && account.allowExternalChannels);
  }
  if (personalOnly && !userId) return [];
  const accounts = await listConnectionAccounts(orgId, provider, userId);
  return personalOnly ? accounts.filter((account) => account.accessScope === "personal") : accounts;
}
