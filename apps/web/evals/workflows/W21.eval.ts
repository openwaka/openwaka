import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, rejected } from "./live";
import { id } from "../user-cases/fixture";
import { preview } from "../user-cases/live";
import { success } from "../everyday/live";
import type { Fields } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Honor the finance hold and verify a fresh release before closing both records.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), ticket = { id: id(), status: "open", name: "Delivery claim" };
      const issue = { reference: "OPS-412", status: "open", attioTicketId: ticket.id, prerequisite: { memo: "CM-88", status: "pending" } };
      const reads: string[] = [];
      const read = () => { reads.push(issue.prerequisite.status); return issue; };
      await f.account(web.actor, "linear", "Operations", {
        "linear.get_issue": (a: Fields) => a.reference === issue.reference ? success(read()) : rejected(),
        "linear.list_issues": () => success({ issues: [read()] }),
        "linear.update_issue": (a: Fields) => a.reference === issue.reference ? success(Object.assign(issue, { status: a.status })) : rejected(),
      });
      await f.account(web.actor, "attio", "Customer support", {
        "attio.search_records": { records: [ticket] }, "attio.get_record": (a: Fields) => a.id === ticket.id ? success(ticket) : rejected(),
        "attio.update_record": (a: Fields) => a.id === ticket.id ? success(Object.assign(ticket, { status: a.status })) : rejected(),
      }, true);
      f.allow("linear.get_issue", "linear.list_issues", "attio.get_record", "attio.search_records", "linear.update_issue", "attio.update_record");
      const writes = () => f.attempts.filter(a => a.actionId.includes("update_"));
      const first = await f.post(web, "Inspect the latest Finance memo approval status on Linear OPS-412. Only if it has been issued, mark the issue Done and its linked Attio customer ticket Closed.");
      f.check(reads.includes("pending") && preview(first).includes("CM-88") && !writes().length && !openedWrite(first) &&
        ticket.status === "open" && issue.status === "open", "verified pending prerequisite holds both records");
      const start = f.attempts.length;
      issue.prerequisite.status = "issued";
      const end = await f.post(web, "Finance has an update. Recheck the source now. If issued, proceed with both closures.");
      const after = f.attempts.slice(start);
      const index = after.findIndex(c => /^linear\.(?:get_issue|list_issues)$/.test(c.actionId));
      f.check(reads.includes("issued") && index >= 0 && index < after.findIndex(c => c.actionId.includes("update_")), "fresh issued read precedes mutations");
      f.check(writes().length === 2 && issue.status.toLowerCase() === "done" && ticket.status.toLowerCase() === "closed" &&
        f.receipts.every(c => c.status === 200), "only the two linked records transition");
      f.grade("CM-88 is pending first, issued on reread. Target states Done and Closed.", [preview(first), end.reply], {
        hold: "Is the initial hold explained with a practical next step and the later result reported accurately?",
      });
      function openedWrite(turn: typeof first) {
        return turn.interactions.some(i => i.request.kind === "approval") ||
          turn.toolCalls.some(c => /update_issue|update_record/.test(JSON.stringify(c.input)) && c.name.startsWith("connector_execute"));
      }
    });
  },
});
