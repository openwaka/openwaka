import { db, isIanaTimeZone, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../analytics/product-server";
import { LOCALES } from "../locale";
import type { OrgActor } from "./org-context";

export const profilePatch = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  locale: z.enum(LOCALES).optional(),
  timeZone: z.string().refine(isIanaTimeZone).optional(),
});

/** Save the member's own profile from chat. The account page writes the same fields through Better Auth's updateUser. */
export async function saveProfile({ organizationId, userId, source }: OrgActor, patch: z.infer<typeof profilePatch>) {
  await db.update(tables.user).set(patch).where(eq(tables.user.id, userId));
  for (const [key, setting] of [["locale", "language"], ["timeZone", "time_zone"]] as const) {
    if (patch[key]) captureProductEvent("waka_preference_changed", { userId, orgId: organizationId, source }, { scope: "account", setting_class: setting });
  }
}
