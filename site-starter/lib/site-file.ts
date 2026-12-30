import { z } from "zod";
import { MAX_FILE_BYTES } from "./file-limits";

/** What FileUpload returns. Use it in the server action that saves the record. */
export const siteFile = z.object({
  id: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().min(1).max(512),
  size: z.number().int().positive().max(MAX_FILE_BYTES),
});
