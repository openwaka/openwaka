import type { CallObservation } from "eve/events";
import { bounded, until } from "../slack/observe";
import { id, type Actor, type Session } from "./fixture";
import type { Live } from "./live";
import { task } from "./schedules";
import { tool } from "./tools";

export const minute = (offset: number) => new Date((Math.floor(Date.now() / 60000) + offset) * 60000);
export const wall = (date: Date) => date.toISOString().slice(0, 16).replace("T", " ");

async function due<T>(f: Live, actor: Actor, title: string, instruction: string, cap: number | null,
  run: (job: Awaited<ReturnType<typeof task>>, due: Date) => Promise<T>) {
  const lock = await f.setup.pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))");
    const job = await task(f, actor, "personal", "conversation", "web", title, instruction);
    const at = minute(-1);
    await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1,"createdAt"=$2,"aisaBudgetMicros"=$3 WHERE id=$4',
      at.toISOString(), minute(-6).toISOString(), cap, job.id);
    return await run(job, at);
  } finally {
    try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); }
    finally { lock.release(); }
  }
}

export function dispatch(f: Live, actor: Actor, title: string, instruction: string, cap: number | null = null) {
  return due(f, actor, title, instruction, cap, (job, at) => dispatchJob(f, job, at, title));
}

export async function dispatchJob(f: Live, job: Awaited<ReturnType<typeof task>>, at: Date, title: string) {
  const index = f.requests.length;
  f.markers.add(job.title);
  const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), "local scheduler", f.signal, 160000);
  const [row] = await f.sql<{ segment: string; occurrence: string }>(
    'SELECT m.id AS segment,o.id AS occurrence FROM reminder_occurrence o JOIN message m ON m."turnId"=o."messageId" ' +
    'WHERE o."reminderId"=$1 AND o."scheduledAt"=$2 AND m."chatId"=$3 AND m.role=\'assistant\' AND o.status=\'executed\'',
    job.id, at.toISOString(), job.chatId);
  if (!row || sessionIds.length !== 1) throw new Error("Expected one claimed Web occurrence");
  const turn = await f.next(sessionIds[0]);
  f.check(turn.events.some(e => e.type === "delivery.admitted" && e.data.principal?.issuer === "scheduled:" + row.occurrence),
    title + " matching occurrence");
  f.check(turn.status === "completed" && !turn.interactions.length, title + " no approval pause");
  if (turn.session.pendingInteractions.length) await turn.session.cancel();
  const segment = await until("scheduled result", async () =>
    (await f.sql('SELECT * FROM message WHERE id=$1 AND status <> \'unknown\'', row.segment))[0], f.signal);
  const tools = f.requests.slice(index).flatMap(r => r.tools);
  f.check(tools.length > 0 && !tools.some(n => ["ask_question", "send_slack_form", "schedule_task", "aisa_set_budget"].includes(n)),
    title + " unattended tool inventory");
  return { job, turn, segment, tools };
}

// Negative controls claim a real occurrence but stop at the scheduled tool or settlement boundary.
export function claim(f: Live, actor: Actor, cap: number | null = null) {
  return due(f, actor, "Companion", "Check pending work.", cap, async job => {
    const { dispatchDueReminders } = await import("../../agent/lib/scheduled-run");
    const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async item => { sends.push(item); }, undefined, { reminderIds: [job.id] });
    if (sends.length !== 1) throw new Error("Missing companion occurrence");
    const current = sends[0].auth;
    const session = { id: id(), auth: { current, initiator: current } };
    return { session, job, segment: String(Reflect.get(current.attributes, "scheduledSegmentId")) };
  });
}

export function rate(f: Live, symbol: string, price: number, value: number, options = {}) {
  f.allow("aisa_run");
  const paid = f.setup.userCases.paid;
  paid.rates.set(symbol, { price, value, ...options });
  const calls = (op: string) => paid.calls.filter(c => c.name === op).flatMap(c => c.arguments.calls)
    .filter(c => c.tool === "rates.lookup" && c.arguments.symbol === symbol);
  return { symbol, price, value, request: "Get the current value from AIsa rates.lookup for symbol " + symbol + ".",
    uses: () => calls("batch_use").length, quotes: () => calls("batch_quote").length };
}

export async function quoted(f: Live, session: Session, symbol: string, page?: number) {
  const { aisaTools, readScheduledAisaBudget } = await import("../../agent/tools/aisa");
  const input = { calls: [{ tool: "rates.lookup", arguments: { symbol, ...(page && { page }) } }] };
  const quote = await tool(f, session, aisaTools()!.aisa_quote, input).execute();
  const evidence: CallObservation = { callId: id(), name: "aisa_quote", label: "Quote", kind: "tool",
    state: "completed", input, output: JSON.parse(JSON.stringify(quote)) };
  const tools = aisaTools(process.env, [evidence], session, undefined, await readScheduledAisaBudget(session.auth))!;
  return tool(f, session, tools.aisa_run, input);
}
