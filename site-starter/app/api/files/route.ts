import { requireMember } from "@/lib/member";
import { fileSignature, readPart } from "@/lib/file-wire";

async function relay(request: Request, kind: "upload" | "download" | "remove") {
  const upload = kind === "upload";
  const member = await requireMember();
  const url = process.env.WAKA_FILES_URL, secret = process.env.WAKA_FILES_SECRET;
  if (process.env.WAKA_SITE_PREVIEW === "1") return Response.json({ error: "preview" }, { status: 403 });
  if (kind === "remove" && member.role !== "team") return Response.json({ error: "not_allowed" }, { status: 403 });
  if (!url || !secret) return Response.json({ error: "unavailable" }, { status: 503 });

  // A custom header prevents cross-origin form submissions. Sign only the authenticated identity.
  const header = request.headers.get("x-file-part");
  if (upload && !header) return new Response(null, { status: 400 });
  let action;
  try {
    action = upload ? { upload: JSON.parse(decodeURIComponent(header!)) } : { [kind]: new URL(request.url).searchParams.get("id") };
  } catch { return new Response(null, { status: 400 }); }

  const bytes = upload ? await readPart(request) : Buffer.alloc(0);
  if (!bytes) return Response.json({ error: "too_large" }, { status: 413 });
  const metadata = Buffer.from(JSON.stringify({ ...action, role: member.role, account: member.account, email: member.email })).toString("base64url");
  const timestamp = String(Date.now());
  const response = await fetch(url, {
    method: "POST", body: bytes, cache: "no-store", redirect: "error",
    headers: {
      "x-waka-file": metadata, "x-waka-timestamp": timestamp,
      "x-waka-signature": fileSignature(secret, timestamp, metadata, bytes),
    },
  });
  const headers = new Headers({ "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
  for (const name of ["content-type", "content-disposition"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

export function POST(request: Request) { return relay(request, "upload"); }
export function GET(request: Request) { return relay(request, "download"); }
export function DELETE(request: Request) { return relay(request, "remove"); }
