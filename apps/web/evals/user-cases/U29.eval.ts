import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { cookieFor, id, protocol, webSession } from "./fixture";
import { confirm } from "./mail";
import { scheduledTools, task } from "./schedules";
import { route } from "./storage";
import { tool } from "./tools";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Cancellation and visibility changes serialize against the current task owner.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const creator = await f.member(), peer = await f.teammate(creator.orgId), admin = await f.teammate(creator.orgId, "admin");
      const cookies = await Promise.all([creator, peer, admin].map(cookieFor));
      const api = (who: number, reminderId: string, method: string, body?: object) => route("orgs/[orgId]/reminders/[reminderId]",
        { orgId: creator.orgId, reminderId }, cookies[who], { method, body: body && JSON.stringify(body) });
      const shared = await task(f, creator, "org"), personal = await task(f, creator);
      const privateChat = await task(f, creator, "org", "task", "telegram");
      f.check((await api(1, shared.id, "PATCH", { status: "paused" })).status, "peer can pause", 200);
      f.check((await api(1, shared.id, "PATCH", { title: "Edit" })).status, "peer edit forbidden", 403);
      f.check((await api(1, shared.id, "DELETE")).status, "peer cancellation forbidden", 403);
      f.check((await api(2, personal.id, "GET")).status, "other personal task hidden from admin", 404);
      await f.sql('UPDATE reminder SET "createdByUserId"=NULL WHERE id=$1', personal.id);
      f.check((await api(2, personal.id, "DELETE")).status, "ownerless personal manageable by admin", 200);
      f.check((await api(2, privateChat.id, "PATCH", { instruction: "Replace" })).status, "private instruction protected", 400);
      f.check((await api(2, privateChat.id, "PATCH", { schedule: { kind: "interval", everyMinutes: 60 } })).status,
        "admin can reschedule shared private task", 200);
      f.check((await api(2, shared.id, "PATCH", { visibility: "personal", instruction: "New" })).status, "creator-only visibility", 403);
      f.check((await api(0, shared.id, "PATCH", { visibility: "personal" })).status, "full instruction required", 400);
      const web = await f.web(creator), update = { id: shared.id, visibility: "personal", instruction: "Review every open order" };
      const proposal = await web.park([{ toolName: "update_scheduled_task", input: update }], "Switch visibility");
      f.check((await shared.state()).visibility === "org" && proposal.request.prompt.includes(update.instruction), "full instruction reviewed before change");
      await confirm(web, proposal.session, "creator");
      f.check((await shared.state()).visibility, "creator switch committed", "personal");
      const op = "cancel_scheduled_task", adminWeb = await f.web(admin);
      for (const method of ["stable", "DELETE", "chat"]) {
        const target = await task(f, creator, "org");
        const input = { id: target.id };
        const parked = method === "DELETE" ? null : await adminWeb.park([{ toolName: op, input }], method + " cancel");
        if (parked) {
          const session = await webSession(admin, parked.session.id);
          const cancel = tool(f, session, (await scheduledTools(f, session))[op], input, parked.turn.toolCalls[0].callId);
          f.check(await cancel.request(), method + " rechecks policy", "user-approval");
          f.check((await cancel.response(await webSession(peer), parked.pending.interactionId)).status, method + " rejects wrong actor", "rejected");
          f.check((await target.state()).status, method + " pending unchanged", "active");
          if (method === "stable") {
            await confirm(adminWeb, parked.session, "stable cancel");
            f.check((await target.state()).status, "stable approval cancels", "cancelled");
            continue;
          }
        }
        const writer = await f.setup.pool.connect(), secret = id();
        let response: Promise<string>;
        try {
          await writer.query("BEGIN");
          const { rows: [row] } = await writer.query(`UPDATE reminder SET visibility='personal',instruction=$1
            WHERE id=$2 AND "createdByUserId"=$3 RETURNING pg_backend_pid() AS pid`, [secret, target.id, creator.userId]);
          response = parked ? adminWeb.send("Approve").then(r => r.text) : api(2, target.id, "DELETE").then(r => r.text());
          await Promise.race([until("cancel waiting on creator", async () => (await f.sql(
            "SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND datname=current_database()", row.pid)).length,
            f.signal, 10000), response]);
          await writer.query("COMMIT");
        } finally { await writer.query("ROLLBACK"); writer.release(); }
        const text = await response;
        if (parked) await parked.session.nextTurn();
        const state = await target.state();
        f.check(state.visibility === "personal" && state.instruction === secret, method + " creator committed");
        f.check(state.status, method + " newly private task remains active", "active");
        f.check(state.nextRunAt ? new Date(state.nextRunAt).toISOString() : null, method + " schedule preserved", target.at);
        f.check(!text.includes(secret), method + " response excludes private instruction");
      }
    });
  },
});
