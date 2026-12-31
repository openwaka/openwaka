import { setTimeout } from "node:timers/promises";
import type { SessionAuthContext } from "eve/context";
import { sessions } from "eve/server";

import { ReviewTooLong } from "@waka/protocol/approval-copy";
import { claimDetails, confirmDetails, dropDetails, failDetails } from "../../lib/connector-approval-target";
import type { Locale } from "../../lib/locale";
import { consoleUrl } from "../../lib/org-link";
import { rejectedApproval } from "./product-events";
import { deniedApproval } from "./review-limit";

type Session = { id: string; auth: { current?: SessionAuthContext | null } };
type Request = { interactionId: string; callId?: string; locale: Locale };
/** Posts one message to the chat and returns its ID. `notice`: Waka's own words with a link, not a part of the review. */
type Post = (text: string, notice?: true) => Promise<string | undefined>;

const undelivered: Record<Locale, (url: string) => string> = {
  en: url => `I couldn't show you everything here, so I haven't done anything. Please ask me again in web chat: ${url}`,
  zh: url => `我没能把要你批准的内容完整发到这里，所以什么都没做。请到网页聊天里再跟我说一次：${url}`,
  "pt-BR": url => `Não consegui mostrar tudo aqui, então não fiz nada. Peça de novo no chat da web: ${url}`,
  de: url => `Ich konnte Ihnen hier nicht alles anzeigen, daher habe ich nichts ausgeführt. Bitte fragen Sie mich im Web-Chat noch einmal: ${url}`,
};

function pinOf(session: Session | undefined, callId?: string) {
  const auth = session?.auth.current, orgId = auth?.attributes.orgId;
  if (auth && typeof orgId === "string" && callId) return { auth, orgId, call: [orgId, auth.principalId, session.id, callId] as const };
}

/**
 * Sends what a long approval covers, one message after another. Only when it returns true may the card follow, and only
 * then can the call be approved. When a message has no receipt, Waka declines the request itself and says why. A list that
 * was interrupted halfway is never sent again: another try for the same request only declines it.
 */
export async function showDetails(session: Session | undefined, request: Request, details: string[], post: Post) {
  const pin = pinOf(session, request.callId);
  if (!session || !pin) return false;
  let claim: Awaited<ReturnType<typeof claimDetails>> | "unknown" = "unknown";
  try {
    claim = await claimDetails(...pin.call);
    if (claim !== "send" && claim !== "failed") return claim === "shown";
    if (claim === "send") {
      for (const text of details) if (!await post(text)) throw new Error("Missing receipt");
      if (await confirmDetails(...pin.call)) return true;
    }
  } catch {
    console.warn("The details of an approval could not be delivered");
  }
  await decline(session.id, pin, request, post, claim === "failed");
  return false;
}

/** For a request whose card did not arrive after its details, or that someone answers without having seen the card. */
export async function declineUnshown(session: Session | undefined, request: Request, post: Post) {
  const pin = pinOf(session, request.callId);
  if (!session || !pin) return;
  const claim = await claimDetails(...pin.call).catch(() => "unknown" as const);
  if (claim === "answered") return;
  if (claim) await decline(session.id, pin, request, post, claim === "failed");
  else await notify(pin.orgId, request.locale, post);
}

async function decline(sessionId: string, { auth, call, orgId }: NonNullable<ReturnType<typeof pinOf>>, { interactionId, locale }: Request, post: Post, again: boolean) {
  if (!again) rejectedApproval(auth, "details_undelivered");
  await failDetails(...call).catch(() => console.warn("An approval without its details could not be marked"));
  const { reason } = deniedApproval(new ReviewTooLong("Setall declined this itself: not all of the details to review reached this chat, so the user saw no approval card."), { current: auth });
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      // The same key each time, because an answer that did arrive would count as a new message the second time.
      await sessions.respond(sessionId, [{ interactionId, optionId: "deny", text: reason }], { auth, idempotencyKey: "undelivered:" + interactionId });
      return await dropDetails(...call).catch(() => undefined);
    } catch {
      if (attempt < 3) await setTimeout(attempt * 250);
    }
  }
  console.warn("An approval without its details could not be declined");
  await notify(orgId, locale, post);
}

async function notify(orgId: string, locale: Locale, post: Post) {
  await post(undelivered[locale](consoleUrl("/chat", orgId)), true).catch(() => console.warn("The notice about an undelivered approval could not be sent"));
}
