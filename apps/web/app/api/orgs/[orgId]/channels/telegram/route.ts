import { captureProductEvent } from "@/lib/analytics/product-server";
import { db, startTelegramBinding, tables } from "@waka/db";
import QRCode from "qrcode";
import { captureConversion } from "@/lib/analytics/server";
import { canLinkChat } from "@/lib/auth/placeholder-email";
import { eq } from "drizzle-orm";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { ensureTelegramWebhook, telegramBotToken, telegramBotUsername } from "@/lib/telegram-bot";

type Params = { params: Promise<{ orgId: string }> };

async function ownBinding(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const { organizationId, userId, role } = ctx.actor;
  const member = await db.query.member
    .findFirst({
      where: { organizationId, userId },
      columns: { id: true },
      with: { user: { columns: { email: true, emailVerified: true } }, telegramBinding: { columns: { boundAt: true, codeExpiresAt: true } } },
    })
    .then((row) => row ?? null);
  return member ? { member, organizationId, userId, admin: isOrgAdminRole(role) } : json({ error: "not_found" }, 404);
}

export async function GET(request: Request, params: Params) {
  const binding = await ownBinding(request, params);
  if (binding instanceof Response) return binding;
  const available = Boolean(telegramBotToken());
  const linked = Boolean(binding.member.telegramBinding?.boundAt);
  let username: string | null = null;
  if (available && binding.admin) {
    try {
      username = await ensureTelegramWebhook();
    } catch {
      return json({ error: "telegram_setup_failed" }, 503);
    }
  } else if (available && linked) {
    username = await telegramBotUsername().catch(() => null);
  }
  // When the open link code expires. Another tab issuing a new link changes it, which ends this tab's link.
  const pendingUntil = binding.member.telegramBinding?.codeExpiresAt?.toISOString() ?? null;
  const linkedAt = binding.member.telegramBinding?.boundAt?.toISOString() ?? null;
  return json({ available, linked, linkedAt, openUrl: linked && username ? `https://t.me/${username}` : null, pendingUntil });
}

export async function POST(request: Request, params: Params) {
  const binding = await ownBinding(request, params);
  if (binding instanceof Response) return binding;
  if (!canLinkChat(binding.member.user)) return json({ error: "email_verification_required" }, 403);
  if (!telegramBotToken()) return json({ error: "telegram_unavailable" }, 403);
  let username: string;
  try {
    username = await ensureTelegramWebhook();
  } catch {
    return json({ error: "telegram_setup_failed" }, 503);
  }
  const { code, expiresAt } = await startTelegramBinding(binding.member.id);
  captureProductEvent("waka_connection_started", { userId: binding.userId, orgId: binding.organizationId }, {
    kind: "channel", provider_class: "telegram", method: "link_code", scope: "personal", entry_point: "console",
  });
  // The start code cannot be typed, so the link is also given as a QR code for a phone with Telegram.
  const link = `https://t.me/${username}?start=${code}`;
  return json({ link, qrImage: await QRCode.toDataURL(link, { width: 240 }), expiresAt: expiresAt.toISOString() });
}

export async function DELETE(request: Request, params: Params) {
  const binding = await ownBinding(request, params);
  if (binding instanceof Response) return binding;
  const [removed] = await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, binding.member.id))
    .returning({ boundAt: tables.telegramBinding.boundAt });
  // A row without boundAt is an unused link code, not a connection.
  if (removed?.boundAt) captureConversion("waka_channel_disconnected", binding.userId, undefined, { org_id: binding.organizationId, channel: "telegram" });
  return json({ linked: false, openUrl: null });
}
