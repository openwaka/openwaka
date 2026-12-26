import { db } from "@waka/db";

// Include previous targets of edited posts. Profile-wide reads must respect every account override.
export async function serviceMode(organizationId: string, source: "social" | "ads", actionId: string, ids: string[]) {
  const targets = [...new Set(ids)];
  const rows = await db.query.serviceToolPolicy.findMany({
    where: { organizationId, source, actionId, ...(targets.length && { targetId: { in: targets } }) },
    columns: { mode: true },
  });
  if (rows.some(row => row.mode === "off")) throw new Error("This tool is turned off for an affected account.");
  if (rows.some(row => row.mode === "ask")) return "ask";
  return targets.length && rows.length === targets.length ? "auto" : null;
}
