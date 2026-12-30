import { MAX_FILE_BYTES, PART_BYTES, unsupportedFile } from "./file-limits";

export type SiteFile = { id: string; name: string; size: number };
export const fileUrl = (id: string) => "/api/files?id=" + encodeURIComponent(id);

export async function uploadFile(file: File, progress?: (percent: number) => void): Promise<SiteFile> {
  if (file.size > MAX_FILE_BYTES) throw new Error("too_large");
  if (!file.size || unsupportedFile(file.name)) throw new Error("unsupported");
  const id = crypto.randomUUID();
  for (let part = 0, start = 0; start < file.size; part++, start += PART_BYTES) {
    const end = Math.min(start + PART_BYTES, file.size);
    const response = await fetch("/api/files", {
      method: "POST", redirect: "error", body: file.slice(start, end),
      headers: { "x-file-part": encodeURIComponent(JSON.stringify({ id, part, name: file.name, type: file.type, size: file.size })) },
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    progress?.(Math.floor(end / file.size * 100));
    if (end === file.size && result.id) return result;
  }
  throw new Error("invalid");
}
