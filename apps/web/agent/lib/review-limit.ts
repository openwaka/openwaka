import { ReviewTooLong } from "@waka/protocol/approval-copy";
import { consoleUrl } from "../../lib/org-link";
import { memberScope, type MemberAuth } from "./tool-support";

/** Why an approval cannot be asked for. One that is too long moves to web chat, which does not know this conversation. */
export function deniedApproval(error: unknown, auth: MemberAuth) {
  const { message } = error as Error;
  const orgId = error instanceof ReviewTooLong && memberScope(auth)?.orgId;
  return { type: "denied" as const, reason: orgId
    ? `${message} Nothing changed. Give the user this link to web chat, where the whole review fits: ${consoleUrl("/chat", orgId)} ` +
      "Web chat does not have this conversation, so also write out the complete request for them to paste there."
    : message };
}
