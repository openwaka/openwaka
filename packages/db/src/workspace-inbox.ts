import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";

import { db, requireRow } from "./client";
import { workspaceInbox, workspaceInboxSender } from "./schema";

type Rule = { pattern: string; kind: "email" | "domain" };

/** Only a single plain mailbox or DNS host. No display names, wildcard rules or domain suffixes. */
export function normalizeInboxSender(input: unknown): Rule | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 254 || /[^\x21-\x7e]/.test(trimmed)) return null;
  const pattern = trimmed.toLowerCase();
  const parts = pattern.split("@");
  const host = parts.pop()!;
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1)!) ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  if (!parts.length) return { pattern, kind: "domain" };
  const [local] = parts;
  if (parts.length !== 1 || local.length > 64 || !/^[a-z0-9_+%'!-]+(?:\.[a-z0-9_+%'!-]+)*$/.test(local)) return null;
  return { pattern, kind: "email" };
}

export function isAllowedInboxSender(senders: readonly Rule[], fromEmail: string) {
  const email = normalizeInboxSender(fromEmail);
  if (email?.kind !== "email") return false;
  const host = email.pattern.split("@")[1];
  return senders.some(({ kind, pattern }) => kind === "domain" ? host === pattern.toLowerCase()
    : kind === "email" && email.pattern === pattern.toLowerCase());
}

export async function ensureWorkspaceInbox(organizationId: string, slugHint = "team") {
  const read = () => db.query.workspaceInbox.findFirst({ where: { organizationId } });
  const current = await read();
  if (current) return current;
  const slug = slugHint.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 39).replace(/^-|-$/g, "") || "team";
  const localPart = slug + "-" + randomBytes(12).toString("hex");
  const [created] = await db.insert(workspaceInbox).values({ organizationId, localPart })
    .onConflictDoNothing({ target: workspaceInbox.organizationId }).returning();
  return created ?? await read().then(requireRow);
}

export function listWorkspaceInboxSenders(organizationId: string) {
  return db.query.workspaceInboxSender.findMany({
    where: { organizationId }, orderBy: { createdAt: "asc", id: "asc" },
    columns: { id: true, pattern: true, kind: true, createdAt: true },
  });
}

export async function addWorkspaceInboxSender(input: Rule & { organizationId: string; addedByUserId: string }) {
  const rule = normalizeInboxSender(input.pattern);
  if (!rule || rule.kind !== input.kind) throw new Error("Invalid inbox sender.");
  const [added] = await db.insert(workspaceInboxSender).values({ ...input, ...rule })
    .onConflictDoNothing({ target: [workspaceInboxSender.organizationId, workspaceInboxSender.pattern] })
    .returning({ id: workspaceInboxSender.id, kind: workspaceInboxSender.kind });
  return added;
}

export async function removeWorkspaceInboxSender(input: { organizationId: string } & ({ senderId: string } | { pattern: string })) {
  const [removed] = await db.delete(workspaceInboxSender).where(and(
    eq(workspaceInboxSender.organizationId, input.organizationId),
    "senderId" in input ? eq(workspaceInboxSender.id, input.senderId) : eq(workspaceInboxSender.pattern, input.pattern.trim().toLowerCase()),
  )).returning({ id: workspaceInboxSender.id, kind: workspaceInboxSender.kind });
  return removed;
}

/** Use the existing HTML parser. Never load external resources or pass active content to the model. */
export function inboxHtmlText(html: string) {
  const stack: DefaultTreeAdapterMap["node"][] = [parseFragment(html)];
  const text: string[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    if ("tagName" in node && ["script", "style", "noscript", "template", "head"].includes(node.tagName)) continue;
    if ("value" in node) text.push(node.value);
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
  }
  return text.join(" ").trim();
}
