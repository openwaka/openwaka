import { createHash } from "node:crypto";
import { z } from "zod";
import type { ConnectionAccount } from "@waka/db";

export const connectorActionId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,200}$/);
/** Also a team MCP server's tool, whose name can hold anything the server chose. */
export const integrationActionId = z.string().min(1).max(200).refine(id => !/\p{Cc}/u.test(id), "Control characters are not allowed.");
export const connectorBatch = z.object({
  service: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  scope: z.enum(["personal", "team"]),
  account: z.string().trim().min(1).max(100).optional().describe("Exact account label. In direct and internal chats, omit when only one account matches the service and scope."),
  items: z.array(z.object({
    actionId: connectorActionId,
    input: z.record(z.string(), z.unknown()),
  }).strict()).min(2).max(20),
  language: z.enum(["zh", "en", "pt-BR", "de"]).optional(),
}).strict();

export type ConnectorBatch = z.infer<typeof connectorBatch>;

/** JSON object keys can be reordered across a durable resume. Array order and full text matter. */
export function stableJson(input: unknown) {
  return JSON.stringify(input, (_, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]])) : value);
}

export function connectorFingerprint(input: unknown, account: ConnectionAccount | string) {
  const full = stableJson(typeof account === "string" ? [input, account] : [input, account.id, account.subjectId, account.providerConfigId, account.connectedAccountId]);
  return createHash("sha256").update(full).digest("hex");
}
