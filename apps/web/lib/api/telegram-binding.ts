import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { captureConversion } from "../analytics/server";
import type { OrgActor } from "./org-context";

export async function unlinkOwnTelegram(actor: OrgActor, memberId: string) {
  const [removed] = await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, memberId))
    .returning({ boundAt: tables.telegramBinding.boundAt });
  // A row without boundAt is an unused link code, not a connection.
  if (removed?.boundAt) captureConversion("waka_channel_disconnected", actor.userId, undefined, { source: actor.source ?? "web", org_id: actor.organizationId, channel: "telegram" });
  return { wasLinked: Boolean(removed?.boundAt) };
}
