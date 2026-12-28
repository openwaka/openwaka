import { createHash } from "node:crypto";

/** Only the profile upload service writes this format. Provider URLs are never pictures in Waka. */
export function memberPhotoUrl(id: string, image: string | null | undefined): string | null {
  const path = `/api/members/${encodeURIComponent(id)}/photo?v=`;
  if (image?.startsWith(path) && /^[a-f0-9]{64}$/.test(image.slice(path.length))) return image;
  if (!image?.startsWith("data:image/webp;base64,")) return null;
  const version = createHash("sha256").update(image).digest("hex");
  return path + version;
}

/** Sanitize adapter results before Better Auth can put a user into a response or cookie cache. */
export function authPhotoUrls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(authPhotoUrls) as T;
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  const row = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(row).map(([key, child]) => [key,
    key === "image" && typeof row.id === "string"
      ? memberPhotoUrl(row.id, typeof child === "string" ? child : null)
      : authPhotoUrls(child),
  ])) as T;
}
