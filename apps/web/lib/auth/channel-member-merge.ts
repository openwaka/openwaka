import { copyMemberFiles, mergeMember, readS3BlobConfig, tables, type Database } from "@waka/db";
import { and, eq, notExists, sql } from "drizzle-orm";

import { workspaceBlobStore } from "../api/blob-runtime";

/** For the transaction around `mergeChannelMember`. */
export const MERGE_TIMEOUT_MS = 15_000;

/** A membership that only a chat app uses, such as a Slack-only or Teams-only one. */
export type ChannelMember = { id: string; userId: string };

/** Copy the personal files before the merge. Returns a cleanup for after it has committed, or null without file storage. */
export async function copyChannelMemberFiles(organizationId: string, source: ChannelMember, userId: string, folder: "from-slack" | "from-teams") {
  if (!readS3BlobConfig(process.env) && !process.env.WAKA_LOCAL_BLOB_DIR?.trim()) return null;
  return copyMemberFiles(workspaceBlobStore(process.env, organizationId).objects(), organizationId, source.userId, userId, folder);
}

/** Merge a chat-only member into the account of the same person, then delete the chat-only account unless another team has it. */
export async function mergeChannelMember(tx: Database, organizationId: string, source: ChannelMember, to: { userId: string; memberId?: string }) {
  await mergeMember(tx, { organizationId, from: { userId: source.userId, memberId: source.id }, to });
  const { member, user } = tables;
  await tx.delete(user).where(and(
    eq(user.id, source.userId), notExists(tx.select({ one: sql`1` }).from(member).where(eq(member.userId, source.userId))),
  ));
}
