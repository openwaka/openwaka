import { fileScopePrefix, sha256Hex } from "@waka/db";

import { authBaseURL } from "../auth/origin";
import { chatMediaType } from "@waka/protocol/chat-media";
import { workspaceBlobStore } from "./blob-runtime";

export function chatFileKey(orgId: string, userId: string, hash: string, filename: string) {
  return fileScopePrefix({ kind: "user", organizationId: orgId, userId }) + `workspace/outputs/shared/${hash}/${filename}`;
}

export async function shareChatFile(orgId: string, userId: string, file: { filename: string; data: Buffer }) {
  const filename = file.filename.replace(/[/\\\p{Cc}]/gu, "_");
  const hash = sha256Hex(file.data);
  await workspaceBlobStore().objects().put(chatFileKey(orgId, userId, hash, filename), file.data);
  const url = new URL(`/api/orgs/${encodeURIComponent(orgId)}/files/${hash}/${encodeURIComponent(filename)}`, authBaseURL());
  return { filename, url: url.href };
}

/**
 * A single `bytes=` range as inclusive offsets. null means serve the whole file (a header this route does not
 * understand, or several ranges); "unsatisfiable" means it starts past the end.
 */
export function byteRange(header: string, size: number): [number, number] | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!suffix) return "unsatisfiable";
    return size ? [Math.max(0, size - suffix), size - 1] : "unsatisfiable";
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;
  return [start, end];
}

/** Headers for a member's private file: raster images and videos are shown in the chat page, everything else downloads. */
export function chatFileHeaders(filename: string): Record<string, string> {
  const name = encodeURIComponent(filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const media = chatMediaType(filename);
  return {
    "cache-control": "private, no-store",
    "content-type": media?.contentType ?? "application/octet-stream",
    "content-disposition": `${media ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    ...(media && { "accept-ranges": "bytes" }),
  };
}

/**
 * A whole file held in memory, answering a single byte range for media. Browsers fetch video in ranges to seek, and
 * Safari plays nothing without them. Chat files are at most 25 MB.
 */
export function chatFileResponse(request: Request, bytes: Uint8Array, filename: string) {
  const headers = chatFileHeaders(filename);
  const size = bytes.byteLength;
  const range = headers["accept-ranges"] && request.headers.get("range");
  const span = range ? byteRange(range, size) : null;
  if (span === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  if (span) {
    const [start, end] = span;
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: {
      ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1),
    } });
  }
  return new Response(bytes.slice(), { headers: { ...headers, "content-length": String(size) } });
}
