import { createReminderForOrg, listRemindersForOrg } from "@/lib/api/reminders-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { NewTask, TaskList } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** A week, and the hour that a change of the clocks adds to it. */
const WINDOW_MS = 8 * 86_400_000;

/** The time a calendar shows, from `?from=` and `?to=`. Null without them, and undefined when they make no sense. */
function windowOf(request: Request) {
  const { searchParams } = new URL(request.url);
  if (!searchParams.has("from") && !searchParams.has("to")) return null;
  const [from, to] = ["from", "to"].map((name) => new Date(searchParams.get(name) ?? ""));
  const length = to!.getTime() - from!.getTime();
  return length > 0 && length <= WINDOW_MS ? { from: from!, to: to! } : undefined;
}

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const window = windowOf(request);
  if (window === undefined) return json({ error: "invalid_input" }, 400);
  return json(await listRemindersForOrg(ctx.actor, window) satisfies TaskList);
}

/** Create a task for the caller's own web chat or linked WhatsApp conversation. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await createReminderForOrg(ctx.actor, body);
  if (!result.ok) return json({ error: result.error }, 400);
  return json({ reminder: result.reminder, firstResultSent: result.firstResultSent } satisfies NewTask, 201);
}
