import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { scriptedTurn } from "../slack/flows";
import { webSession } from "../user-cases/fixture";
import { scheduledTools } from "../user-cases/schedules";
import { tool } from "../user-cases/tools";
import { everyday, room } from "./fixture";

export default defineEval<typeof config>({
  description: "Scheduling rejects invalid syntax, impossible local times and unsafe audiences before writes.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { parseScheduleInput: parse } = await import("../../../../packages/db/src/reminder-schedule");
      const { minIntervalMinutesForEnv } = await import("../../../../packages/db/src/reminder-cadence");
      const actor = await f.member(), session = await webSession(actor), zone = "Asia/Singapore";
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, actor.userId);
      const fields = { title: "Reconcile", instruction: "List totals" };
      const weekly = { ...fields, kind: "weekly", weekdays: [1], time: "09:00" };
      const def = (await scheduledTools(f, session)).schedule_task;
      const now = new Date("2027-01-01T00:00Z");
      for (const min of [10, 30]) {
        const floor = minIntervalMinutesForEnv(min === 30 ? { VERCEL: "1" } : {});
        // The serial runner owns this process. Supply only a synthetic cadence claim while building the definition.
        const previous = process.env.VERCEL_OIDC_TOKEN;
        let definition;
        try {
          if (min === 30) process.env.VERCEL_OIDC_TOKEN = "eval." + Buffer.from('{"plan":"hobby"}').toString("base64url") + ".eval";
          definition = (await scheduledTools(f, session)).schedule_task;
        } finally {
          if (previous === undefined) delete process.env.VERCEL_OIDC_TOKEN;
          else process.env.VERCEL_OIDC_TOKEN = previous;
        }
        const schema = definition.inputSchema as unknown as { safeParse(input: unknown): { success: boolean } };
        const interval = (everyMinutes: number) => ({ ...fields, kind: "interval", everyMinutes });
        f.check(floor === min && !schema.safeParse(interval(5)).success && !schema.safeParse(interval(min - 1)).success &&
          schema.safeParse(interval(min)).success && !schema.safeParse({ ...weekly, weekdays: [0] }).success, "schema floor and weekday " + min);
        f.check(parse(interval(5), zone, now, { minIntervalMinutes: floor }), "domain minimum " + min, { ok: false, error: "interval_too_short" });
      }
      for (const [label, invalid] of [["seconds", { kind: "once", at: "2030-05-01 13:30:01" }],
        ["extra", { ...weekly, everyMinutes: 45 }], ["empty", { ...weekly, weekdays: [] }],
        ["past", { kind: "once", at: "2001-01-01 09:00" }]] as const) {
        const decision = await tool(f, session, def, { ...fields, ...invalid }).request();
        f.check(!parse(invalid, zone, now).ok && typeof decision === "object" && decision.type === "denied" &&
          decision.reason.includes(zone), label + " rejected with local zone");
      }
      const valid = parse({ kind: "once", at: "2027-01-02 09:30" }, zone, now);
      f.check(valid.ok && valid.nextRunAt.toISOString() === "2027-01-02T01:30:00.000Z", "local minute accepted");
      const conflict = await tool(f, session, def, { ...weekly, visibility: "org", contextMode: "conversation" }).request();
      f.check(typeof conflict === "object" && conflict.type === "denied" && /team task/.test(conflict.reason), "team conversation denied");
      await room(f, async s => {
        const shared = await scriptedTurn(s, [[{ toolName: "schedule_task", input: { ...weekly, visibility: "personal" } }], "Done."]);
        f.check(!shared.observed.interactions.length && /direct chat/i.test(JSON.stringify(shared.observed.toolCalls) +
          shared.calls.at(-1)?.input) && !(await s.reminders()).length, "shared personal denied before approval");
      });
      f.check((await f.sql('SELECT 1 FROM reminder WHERE "organizationId"=$1', actor.orgId)).length, "no direct writes", 0);
    });
  },
});
