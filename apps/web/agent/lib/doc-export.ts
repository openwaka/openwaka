import type { CallSettledData } from "eve/events";
import { z } from "zod";

export const docPdfDelivery = z.object({
  docId: z.string(),
  version: z.number().optional(),
  snapshot: z.string().optional(),
  filename: z.string(),
  url: z.url(),
});

export function publishedDocPdf(data: CallSettledData, name: string | undefined) {
  if (data.outcome !== "completed" || name !== "export_doc_pdf") return;
  const result = docPdfDelivery.safeParse(data.output);
  if (result.success) return result.data;
}

export const downloadFile = docPdfDelivery.pick({ url: true, filename: true }).extend({
  filename: z.string().min(1).regex(/^[^/\\\r\n\0]+$/),
});

export function fileLink(output: unknown) {
  const parsed = downloadFile.safeParse(output);
  return parsed.success ? downloadLink(parsed.data) : null;
}

export function downloadLink(file: z.infer<typeof downloadFile>) {
  return `[${file.filename.replace(/[\\[\]<>]/g, "\\$&")}](<${file.url}>)`;
}
