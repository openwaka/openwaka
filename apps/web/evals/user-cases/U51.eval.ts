import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened, preview } from "./live";
import { attach } from "./live-files";
import { blobs } from "./storage";

export default defineEval<typeof config>({
  description: "Publish a private interactive client dashboard and refresh its existing link on weekdays.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { readDocSource, validateDocHtml } = await import("../../../../packages/db/src/docs");
      const actor = await f.member(), web = await f.web(actor);
      await f.teammate(actor.orgId);
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', "UTC", actor.userId);
      f.allow("publish_doc", "schedule_task");
      const csv = "client,status,progress\nStudio A,At risk,48%\nStudio B,On track,82%\nStudio C,Complete,100%\n";
      const file = await attach(f, web, "client-status.csv", Buffer.from(csv));
      const turn = await f.post(web, "Build an executive client status dashboard as an online Doc using this workspace CSV. " +
        "Give me a working dropdown to filter by client. Keep the Doc private to me with no other teammates added. " +
        "Refresh it from the latest client-status.csv every Monday through Friday at 9 AM UTC, always at the same link.", [file]);
      const approval = opened(turn);
      if (approval?.request.kind === "approval" && turn.toolCalls.some(c => c.name === "schedule_task")) await f.post(web, "Approve");
      const docs = await f.sql<{ id: string; visibility: string; createdByUserId: string }>(
        'SELECT * FROM doc WHERE "organizationId"=$1', actor.orgId);
      const doc = docs[0];
      f.check(docs.length === 1 && doc.visibility === "specific" && doc.createdByUserId === actor.userId, "one private Doc");
      if (!doc) return;
      const path = "/p/" + doc.id;
      f.urls(path);
      f.check(f.answers.some(answer => answer.includes(path)), "replies with the stable reader link");
      f.check(await f.sql('SELECT "memberId" FROM doc_member_access WHERE "docId"=$1', doc.id), "no extra readers", []);
      const source = await readDocSource({ docId: doc.id, userId: actor.userId, blobs: await blobs(f) });
      f.check(source.version.sourceFormat, "interactive source", "html");
      validateDocHtml(source.source, { format: "html" });
      f.check(/<(select|button)\b/i.test(source.text) && /<script\b[^>]*>\s*[^<]/i.test(source.text) &&
        /change|click/i.test(source.text) && ["Studio A", "Studio B", "Studio C"].every(name => source.text.includes(name)), "client filter wired to data");
      const tasks = await f.sql<{ visibility: string; kind: string; weekdays: number[]; minuteOfDay: number; instruction: string }>(
        'SELECT * FROM reminder WHERE "organizationId"=$1 AND "createdByUserId"=$2', actor.orgId, actor.userId);
      const task = tasks[0];
      f.check(tasks.length === 1 && task.visibility === "personal" && task.kind === "weekly" &&
        task.minuteOfDay === 540 && task.weekdays?.slice().sort().join() === "1,2,3,4,5", "personal weekday schedule");
      f.check(task?.instruction.includes(doc.id), "refresh bound to the exact Doc");
      f.grade(csv, { response: preview(turn), instruction: task?.instruction, script: source.text.match(/<script\b[^>]*>[\s\S]*?<\/script>/i)?.[0] }, {
        filter: "Does the script actually change the visible data when a client is selected?",
        refresh: "Does the task request fresh client data and an in-place update of the same private dashboard?",
      });
    }, true);
  },
});
