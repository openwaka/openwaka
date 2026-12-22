import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { api } from "../everyday/fixture";
import { task } from "../user-cases/schedules";
import { collect } from "./collector";
import { race } from "./locks";

export default defineEval<typeof config>({
  description: "Run now rechecks task eligibility after waiting and reuses only eligible manual runs.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const owner = await f.member(), web = await f.web(owner), peer = await f.web(await f.teammate(owner.orgId, "admin"));
      const create = () => task(f, owner, "org");
      const run = (reminderId: string, who = peer) => api(who, "reminders/[reminderId]/run", "POST", {}, { reminderId });
      const rows = (id: string) => f.sql('SELECT * FROM reminder_occurrence WHERE "reminderId"=$1', id);
      await collect(f, async (sink, flush) => {
        const events = () => sink.events.filter(e => e.event === "waka_scheduled_run_requested" && e.properties.org_id === owner.orgId);
        const control = await create();
        const pair = await Promise.all([run(control.id), run(control.id)]);
        const [a, b] = await Promise.all(pair.map(r => r.json()));
        f.check(pair.map(r => r.status).sort(), "one double-click admission", [200, 201]);
        f.check(a.occurrenceId === b.occurrenceId && a.reused !== b.reused && a.deferred && b.deferred, "pending ID reused");
        await f.sql(`UPDATE reminder_occurrence SET status='failed',error='execution_failed',"executedAt"=now() WHERE id=$1`, a.occurrenceId);
        const fast = await run(control.id), prior = await fast.json();
        f.check(fast.status === 200 && prior.reused && !prior.deferred && prior.status === "failed" &&
          prior.occurrenceId === a.occurrenceId, "failed run reused inside minute");
        await f.sql(`UPDATE reminder_occurrence SET "createdAt"=now()-interval '2 min',"executedAt"=now()-interval '90 seconds' WHERE id=$1`, a.occurrenceId);
        const fresh = await run(control.id);
        f.check(fresh.status === 201 && (await fresh.json()).occurrenceId !== a.occurrenceId, "new request after both timestamps age out");
        const pause = await api(web, "reminders/[reminderId]", "PATCH", { status: "paused" }, { reminderId: control.id });
        f.check(pause.ok && (await rows(control.id)).length === 2 && (await run(control.id)).status === 400, "run before pause retains history");
        await flush();
        f.check(events().length, "only new manual runs tracked", 2);
        for (const state of ["paused", "cancelled", "completed", "personal", "paused with pending"]) {
          const item = await create(), personal = state === "personal", reuse = state.endsWith("pending");
          if (reuse && (await run(item.id)).status !== 201) throw new Error("Missing prior manual run");
          await flush();
          const count = events().length;
          const result = await race(f, "reminder", personal ?
            `UPDATE reminder SET visibility='personal',instruction='Private summary' WHERE id=$1` :
            'UPDATE reminder SET status=$2,"nextRunAt"=null WHERE id=$1',
            personal ? [item.id] : [item.id, reuse ? "paused" : state], () => run(item.id));
          const current = await item.state(), data = await result.json();
          f.check(personal ? current.visibility === state : current.status === (reuse ? "paused" : state), state + " committed first");
          f.check(result.status === (personal ? 404 : 400) && data.error === (personal ? "not_found" : "not_runnable") &&
            !data.occurrenceId, state + " denies queued run");
          f.check((await rows(item.id)).length, state + " adds no occurrence", Number(reuse));
          await flush();
          f.check(events().length === count, state + " adds no run event");
        }
      });
      // The next global scheduler tick must not dispatch this actor's pending controls.
      await f.sql(`DELETE FROM reminder_occurrence WHERE status='pending' AND "reminderId" IN
        (SELECT id FROM reminder WHERE "organizationId"=$1)`, owner.orgId);
    });
  },
});
