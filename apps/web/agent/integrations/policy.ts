import { db } from "@waka/db";

// Include previous targets of edited posts. Profile-wide reads must respect every currently connected account override.
export async function serviceMode(
  organizationId: string,
  source: "social" | "ads",
  actionId: string,
  ids: string[],
  options?: { incomplete?: boolean; activeIds?: () => Promise<string[]> },
) {
  const targets = [...new Set(ids)];
  let rows = await db.query.serviceToolPolicy.findMany({
    where: { organizationId, source, actionId, ...(targets.length && { targetId: { in: targets } }) },
    columns: { targetId: true, mode: true },
  });
  if (!targets.length && rows.length && options?.activeIds) {
    const active = new Set(await options.activeIds());
    rows = rows.filter(row => active.has(row.targetId));
  }
  if (rows.some(row => row.mode === "off")) throw new Error("This tool is turned off for an affected account.");
  if (rows.some(row => row.mode === "ask")) return "ask";
  return !options?.incomplete && targets.length && rows.length === targets.length ? "auto" : null;
}
