import { appBaseURL } from "@/lib/auth/origin";
import { normalizeMemberPhoto, saveMemberPhoto } from "@/lib/api/member-photo";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { AVATAR_INPUT_MAX_BYTES } from "@/lib/avatar-upload";

/** Behind a proxy, `request.url` can hold an internal address, so the public one counts too. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin"), base = appBaseURL();
  return origin === new URL(request.url).origin || (!!base && origin === new URL(base).origin);
}

export async function PUT(request: Request) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!sameOrigin(request)) return Response.json({ error: "forbidden" }, { status: 403 });
  // Read a bounded stream even when Content-Length is absent or dishonest.
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "photo_invalid" }, { status: 400 });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > AVATAR_INPUT_MAX_BYTES) {
        await reader.cancel();
        return Response.json({ error: "photo_invalid" }, { status: 413 });
      }
      chunks.push(value);
    }
    const image = await normalizeMemberPhoto(Buffer.concat(chunks));
    return Response.json(await saveMemberPhoto(userId, image));
  } catch (error) {
    if (error instanceof Error && error.message === "photo_invalid") return Response.json({ error: "photo_invalid" }, { status: 400 });
    throw error;
  }
}

export async function DELETE(request: Request) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!sameOrigin(request)) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json(await saveMemberPhoto(userId, null));
}
