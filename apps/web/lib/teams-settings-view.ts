import { z } from "zod";

const settings = z.object({
  connectionId: z.string(),
  access: z.object({ allowed: z.array(z.string()), blocked: z.array(z.string()) }),
  // Null when Teams did not return them.
  channels: z.array(z.object({
    id: z.string(), name: z.string(), teamId: z.string(), teamName: z.string(), defaultModel: z.string().nullable(),
  })).nullable(),
  catalog: z.array(z.object({ id: z.string(), name: z.string(), tier: z.enum(["balanced", "fast", "deep"]).optional() })),
});

export type TeamsSettings = z.infer<typeof settings>;

export function parseTeamsSettings(body: unknown): TeamsSettings | null {
  return settings.safeParse(body).data ?? null;
}

/** People paste lists from mail clients and spreadsheets. Returns null when anything in the text is not an email address. */
export function parseEmails(text: string): string[] | null {
  const parts = text.split(/[\s,;，；、]+/).map(part => part.replace(/^<|>$/g, "").toLowerCase()).filter(Boolean);
  return parts.length && parts.length <= 500 && parts.every(part => z.email().safeParse(part).success) ? [...new Set(parts)] : null;
}
