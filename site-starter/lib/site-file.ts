import { MAX_FILE_BYTES } from "./file-limits";

/** Check what FileUpload returned, in the server action that saves the record. */
export function parseSiteFile(input: unknown) {
  const { id, name, size } = (input ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id) || typeof name !== "string" || !name || name.length > 512
    || typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_FILE_BYTES) throw new Error("invalid_file");
  return { id, name, size };
}
