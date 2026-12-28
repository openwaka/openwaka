import { db, memberPhotoUrl, tables } from "@waka/db";
import { and, eq, inArray } from "drizzle-orm";
import sharp from "sharp";

import { captureProductEvent } from "../analytics/product-server";
import { AVATAR_INPUT_MAX_BYTES, AVATAR_SIZE } from "../avatar-upload";
import { resolveRequestUserId } from "../auth/session-user";

/** Decode the actual bytes, bound decoder memory, and re-encode without EXIF, XMP or other metadata. */
export async function normalizeMemberPhoto(bytes: Uint8Array): Promise<string> {
  if (!bytes.length || bytes.length > AVATAR_INPUT_MAX_BYTES) throw new Error("photo_invalid");
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "warning", animated: false });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || !["png", "jpeg", "webp", "gif"].includes(metadata.format ?? "")) throw new Error();
    const output = await image.rotate().resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "centre" }).webp({ quality: 85 }).toBuffer();
    return `data:image/webp;base64,${output.toString("base64")}`;
  } catch {
    throw new Error("photo_invalid");
  }
}

/** The caller supplies its authenticated identity, never an upload's target user. */
export async function saveMemberPhoto(userId: string, image: string | null, actor: { orgId?: string; source?: "agent" } = {}) {
  const changed = await db.update(tables.user).set({ image, updatedAt: new Date() })
    .where(eq(tables.user.id, userId)).returning({ id: tables.user.id });
  if (!changed.length) throw new Error("not_found");
  captureProductEvent("waka_preference_changed", { userId, ...actor }, {
    scope: "account", setting_class: "picture", action: image ? "set" : "remove",
  });
  return { image: memberPhotoUrl(userId, image) };
}

/** No distinction between a missing picture, a missing account and a caller who cannot see it. */
export async function readMemberPhoto(request: Request, userId: string): Promise<Response> {
  const absent = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  const viewer = await resolveRequestUserId(request);
  if (!viewer) return absent();
  if (viewer !== userId) {
    const teams = db.select({ id: tables.member.organizationId }).from(tables.member).where(eq(tables.member.userId, viewer));
    const [shared] = await db.select({ id: tables.member.id }).from(tables.member)
      .where(and(eq(tables.member.userId, userId), inArray(tables.member.organizationId, teams))).limit(1);
    if (!shared) return absent();
  }
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { image: true } });
  const address = memberPhotoUrl(userId, user?.image);
  if (!address || new URL(request.url).search !== new URL(address, request.url).search) return absent();
  const headers = {
    "Cache-Control": "private, no-cache",
    "Content-Type": "image/webp",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Vary": "Cookie",
    ETag: `"${new URL(request.url).searchParams.get("v")}"`,
  };
  // Recheck membership before every conditional response, including after removal or sign-out.
  if (request.headers.get("if-none-match") === headers.ETag) return new Response(null, { status: 304, headers });
  return new Response(Buffer.from(user!.image!.slice("data:image/webp;base64,".length), "base64"), { headers });
}
