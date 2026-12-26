/**
 * Client-side reading of GET and POST /api/orgs/{orgId}/channels/telegram. Nothing from the response reaches an href
 * or an img src unless it has the exact shape the server builds (app/api/orgs/[orgId]/channels/telegram/route.ts).
 */

const OPEN_URL = /^https:\/\/t\.me\/[a-z0-9_]+$/i;
const START_LINK = /^https:\/\/t\.me\/[a-z0-9_]+\?start=[A-Za-z0-9_-]{32}$/i;
const QR_IMAGE = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;

export type TelegramLinkStatus = {
  available: boolean;
  linked: boolean;
  linkedAt: string | null;
  /** `https://t.me/<bot>`, only while linked. */
  openUrl: string | null;
  /** When the open link expires. A link issued in another tab changes it. */
  pendingUntil: string | null;
};

/** A freshly issued link: `https://t.me/<bot>?start=<code>`, the same link as a QR code, and when it expires. */
export type TelegramLink = { link: string; qrImage: string; expiresAt: string };

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function parseTelegramStatus(body: Record<string, unknown>): TelegramLinkStatus {
  const linked = body.linked === true;
  const openUrl = text(body.openUrl);
  return {
    available: body.available === true,
    linked,
    linkedAt: linked ? text(body.linkedAt) : null,
    openUrl: linked && openUrl && OPEN_URL.test(openUrl) ? openUrl : null,
    pendingUntil: text(body.pendingUntil),
  };
}

/** A freshly issued link, or null unless every field has the shape the server builds. */
export function parseTelegramLink(body: Record<string, unknown>): TelegramLink | null {
  const { link, qrImage, expiresAt } = body;
  if (typeof link !== "string" || !START_LINK.test(link)) return null;
  if (typeof qrImage !== "string" || !QR_IMAGE.test(qrImage)) return null;
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) return null;
  return { link, qrImage, expiresAt };
}
