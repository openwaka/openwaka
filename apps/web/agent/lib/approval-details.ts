import type { SessionAuthContext } from "eve/context";
import { sessions } from "eve/server";

import { ReviewTooLong } from "../../lib/approval-copy";
import { claimDetails, confirmDetails } from "../../lib/connector-approval-target";
import { rejectedApproval } from "./product-events";
import { deniedApproval } from "./review-limit";

type Session = { id: string; auth: { current?: SessionAuthContext | null } };
type Request = { interactionId: string; callId?: string };

/**
 * Sends what a long approval covers, one message after another. Only when it returns true may the card follow, and only
 * then can the call be approved. When a message has no receipt, Waka declines the request itself and says why. A list that
 * was interrupted halfway is never sent again.
 */
export async function showDetails(session: Session | undefined, { interactionId, callId }: Request, details: string[], post: (text: string) => Promise<string | undefined>) {
  const auth = session?.auth.current, orgId = auth?.attributes.orgId;
  if (!auth || typeof orgId !== "string" || !callId) return false;
  const pin = [orgId, auth.principalId, session.id, callId] as const;
  const claim = await claimDetails(...pin);
  if (claim !== "send") return claim === "shown";
  try {
    for (const text of details) if (!await post(text)) throw new Error("Missing receipt");
    return await confirmDetails(...pin);
  } catch {
    console.warn("The details of an approval could not be delivered");
  }
  rejectedApproval(auth, "details_undelivered");
  const { reason } = deniedApproval(new ReviewTooLong("Waka declined this itself: not all of the details to review reached this chat, so the user saw no approval card."), { current: auth });
  await sessions.respond(session.id, [{ interactionId, optionId: "deny", text: reason }], { auth })
    .catch(() => console.warn("An approval without its details could not be declined"));
  return false;
}
