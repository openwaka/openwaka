import { createHmac } from "node:crypto";
import { PART_BYTES } from "./file-limits";

export function fileSignature(secret: string, timestamp: string, metadata: string, bytes: Uint8Array) {
  return createHmac("sha256", secret).update(timestamp + "." + metadata + ".").update(bytes).digest("hex");
}

// Bound both hops even for chunked requests without a Content-Length.
export async function readPart(request: Request) {
  if (Number(request.headers.get("content-length")) > PART_BYTES) return null;
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PART_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}
