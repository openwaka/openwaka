import { createHash } from "node:crypto";
import { z } from "zod";
import type { ConnectionAccount } from "@waka/db";

export const connectorActionId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,200}$/);
export const connectorBatch = z.object({
  service: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  scope: z.enum(["personal", "team"]),
  account: z.string().trim().min(1).max(100),
  items: z.array(z.object({
    actionId: connectorActionId,
    input: z.record(z.string(), z.unknown()),
  }).strict()).min(2).max(20),
  language: z.enum(["zh", "en", "pt-BR", "de"]).optional(),
}).strict();

export type ConnectorBatch = z.infer<typeof connectorBatch>;

export function connectorFingerprint(value: unknown) {
  // JSON object keys can be reordered across a durable resume. Array order, full text and account identity matter.
  const full = JSON.stringify(value,
    (_, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]])) : value);
  return createHash("sha256").update(full).digest("hex");
}

export function batchFingerprint(input: ConnectorBatch, account: ConnectionAccount) {
  return connectorFingerprint([input, account.id, account.subjectId, account.providerConfigId, account.connectedAccountId]);
}
