import { captureConversion } from "../analytics/server";
import { captureProductEvent } from "../analytics/product-server";
import QRCode from "qrcode";
import { deleteWhatsappBinding, db, startWhatsappBinding, whatsappBindingView, whatsappBlockedCountries, type WhatsappSettings } from "@waka/db";

import { canLinkChat } from "../auth/placeholder-email";
import type { ConnectEntry, OrgActor } from "./org-context";

/**
 * The caller's own WhatsApp link in this organization. Every member links their own account; nobody
 * can see or change another member's link. Linking is done by sending the returned code from WhatsApp to the
 * deployment's number; the Eve WhatsApp channel consumes it.
 */
export type WhatsappBindingStatus = {
  linked: boolean;
  aiChatAvailable: boolean | null;
  blockedCountries: string[];
  linkedAt: string | null;
  /** When the code from the last request expires, while it is unused. */
  pendingUntil: string | null;
  /** Direct wa.me chat URL for the connected business number. */
  openUrl: string | null;
};

export type WhatsappLinkStart = {
  /** Send this text from WhatsApp to the deployment's number. */
  code: string;
  expiresAt: string;
  /** wa.me link that opens a chat with the number and the code typed in. */
  link: string;
  qrImage: string;
};

export async function readOwnWhatsappBinding(actor: OrgActor, settings: WhatsappSettings | null): Promise<WhatsappBindingStatus | null> {
  const memberId = await memberIdOf(actor);
  if (!memberId) return null;
  const displayNumber = settings?.displayNumber ?? null;
  const [view, blocked] = await Promise.all([
    whatsappBindingView(memberId, displayNumber),
    settings ? whatsappBlockedCountries(settings.phoneNumberId).catch(() => {
      console.warn("Could not read the countries WhatsApp refuses");
      return [];
    }) : [],
  ]);
  return {
    linked: view.linked,
    aiChatAvailable: view.aiChatAvailable,
    blockedCountries: view.linked ? blocked.filter((country) => country === view.country) : blocked,
    linkedAt: view.linkedAt?.toISOString() ?? null,
    pendingUntil: view.pendingUntil?.toISOString() ?? null,
    openUrl: view.linked && view.aiChatAvailable !== false && displayNumber ? `https://wa.me/${displayNumber}` : null,
  };
}

/** Issues a new code for the caller; it replaces any unused one. An account already linked stays linked until then. */
export async function startOwnWhatsappLink(actor: OrgActor, displayNumber: string, entry: ConnectEntry): Promise<WhatsappLinkStart | { error: "email_verification_required" } | null> {
  const member = await db.query.member.findFirst({
    where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true },
    with: { user: { columns: { email: true, emailVerified: true } } },
  });
  if (!member) return null;
  if (!canLinkChat(member.user)) return { error: "email_verification_required" };
  const { code, expiresAt } = await startWhatsappBinding(member.id);
  captureProductEvent("waka_connection_started", { userId: actor.userId, orgId: actor.organizationId }, {
    kind: "channel", provider_class: "whatsapp", method: "link_code", scope: "personal", entry_point: entry,
  });
  const link = `https://wa.me/${displayNumber}?text=${encodeURIComponent(code)}`;
  return { code, expiresAt: expiresAt.toISOString(), link, qrImage: await QRCode.toDataURL(link, { width: 240 }) };
}

export async function unlinkOwnWhatsapp(actor: OrgActor): Promise<{ removed: boolean; wasLinked: boolean } | null> {
  const memberId = await memberIdOf(actor);
  if (!memberId) return null;
  const binding = await db.query.whatsappBinding.findFirst({ where: { memberId }, columns: { boundAt: true } });
  const removed = await deleteWhatsappBinding(memberId);
  // A row without boundAt is an unused link code, not a connection.
  const wasLinked = removed && Boolean(binding?.boundAt);
  if (wasLinked) captureConversion("waka_channel_disconnected", actor.userId, undefined, { source: actor.source ?? "web", org_id: actor.organizationId, channel: "whatsapp" });
  return { removed, wasLinked };
}

async function memberIdOf(actor: OrgActor): Promise<string | null> {
  const member = await db.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true } }).then((row) => row ?? null);
  return member?.id ?? null;
}
