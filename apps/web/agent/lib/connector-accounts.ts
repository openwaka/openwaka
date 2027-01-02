import { listConnectionAccounts } from "@waka/db";
import { automatedTurn, type ChatAudience } from "./chat-audience";
import type { MemberAuth } from "./tool-support";
import { MEMBER_AUTHENTICATORS } from "./whatsapp-auth";

/**
 * Whether a one-to-one chat in this channel may use accounts shared with the member's department. A new channel does not
 * compile until someone decides. Email is out: a reply is kept and forwarded outside Setall.
 */
const DEPARTMENT_CHANNEL: Record<(typeof MEMBER_AUTHENTICATORS)[number], boolean> = {
  "waka-web": true, "waka-whatsapp": true, "waka-telegram": true, "waka-imessage": true, "waka-slack": true, "waka-teams": true,
  "waka-email": false,
};

/**
 * Whether accounts shared with the member's department may be used here: only where the member asks and alone reads the
 * answer. No email, room, shared conversation, scheduled task, goal check, event or request from a file comment qualifies.
 */
export function departmentAccountsAllowed(auth: MemberAuth, audience: ChatAudience["audience"]) {
  const attrs = auth.current?.attributes;
  const channel = MEMBER_AUTHENTICATORS.find((name) => name === auth.current?.authenticator);
  return audience === "direct" && Boolean(channel && DEPARTMENT_CHANNEL[channel]) && auth.current?.principalType === "user" && !automatedTurn(auth)
    && !attrs?.eventRunId && !attrs?.goalId && !attrs?.webAudience;
}

// An external requester or scheduled team task has no personal account owner.
// Without a userId only team accounts are listed. A room limited to personal accounts lists the requester's private ones,
// excluding grants in either direction. Mixed internal Slack rooms use the same visibility as a DM.
// External Slack channels can only see team accounts explicitly enabled for external channels,
// and respect the workspace-wide "Team accounts in Slack channels" switch (`personalOnly`).
// `department` adds the accounts shared with the requester's department. Pass departmentAccountsAllowed and nothing else.
export async function chatConnectionAccounts(
  orgId: string,
  userId: string | null,
  personalOnly = false,
  provider?: string,
  externalOnly = false,
  department = false,
) {
  if (externalOnly) {
    if (personalOnly) return [];
    const accounts = await listConnectionAccounts(orgId, provider, null);
    return accounts.filter((account) => account.scope === "team" && account.allowExternalChannels);
  }
  if (personalOnly && !userId) return [];
  const accounts = await listConnectionAccounts(orgId, provider, userId, undefined, { department });
  return personalOnly ? accounts.filter((account) => account.accessScope === "personal") : accounts;
}
