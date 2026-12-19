import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id, protocol, webSession } from "./fixture";
import { memory } from "./shared";
import { action, mailbox } from "./mail";
import { blobs, seedDoc } from "./storage";
import { scheduledTools, task } from "./schedules";
import { endpoint } from "./mcp";
import { refused, tool } from "./tools";

export default defineEval<typeof config>({
  description: "One login and identical labels keep two organizations independent.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { connectorTools } = await import("../../agent/tools/connectors");
      const { listDocs, readDocHtml, updateDoc } = await import("../../../../packages/db/src/docs");
      const { visibleReminderWhere } = await import("../../../../packages/db/src/reminder-management");
      const { db } = await import("@waka/db"), store = await blobs(f);
      const first = await f.member(), second = await f.teammate((await f.member()).orgId, "admin", first.userId);
      const fixtures = await Promise.all([first, second].map(async actor => {
        const session = await webSession(actor), marker = id();
        const doc = await seedDoc(f, actor, marker), job = await task(f, actor, "personal", "conversation", "web", "Review", marker);
        const note = await memory(f, session, "personal"), box = await mailbox(f, actor, "Mail"), server = await endpoint(f, actor, session);
        await note.save(marker);
        server.respond(res => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ marker })));
        return { actor, session, marker, docId: doc.doc.id, job, note, box, server };
      }));
      f.check(fixtures[0].note.key !== fixtures[1].note.key, "personal namespaces differ");
      for (const [i, current] of fixtures.entries()) {
        const { actor, session, marker, docId, job, note, box, server } = current, other = fixtures[1-i];
        const reader = { userId: actor.userId, organizationId: actor.orgId };
        const docs = await listDocs(reader, { query: "Weekly review" });
        f.check(docs.total === 1 && docs.items[0].id === docId && Buffer.from((await readDocHtml({ ...reader, docId, blobs: store })).bytes)
          .toString().includes(marker), "scoped Doc " + i);
        f.check(await refused(() => readDocHtml({ ...reader, docId: other.docId, blobs: store }), /not_found/), "foreign Doc " + i);
        const tasks = await tool(f, session, (await scheduledTools(f, session)).list_scheduled_tasks, {}).execute();
        const lookup = (id: string) => db.query.reminder.findFirst({ where: { ...visibleReminderWhere(reader), id } });
        f.check(contains(tasks, job.id) && !contains(tasks, other.job.id) && (await lookup(job.id))?.instruction === marker &&
          !await lookup(other.job.id), "scoped tasks " + i);
        const value = (await note.read())!.content;
        f.check(value.includes(marker) && !value.includes(other.marker), "private memory " + i);
        const prior = other.box.attempts().length;
        const result = await tool(f, session, connectorTools()![action], { account: "Mail", scope: "personal",
          actionId: "gmail.fetch_emails", input: { query: "invoice" } }).execute();
        f.check(contains(result, box.canary) && !contains(result, other.box.canary) && box.attempts().length === 1 &&
          other.box.attempts().length === prior, "scoped mailbox " + i);
        f.check(await refused(() => server.headers(other.session), /unavailable/) && !server.requests.length, "wrong principal stopped locally " + i);
        const response = await fetch(server.url, { headers: await server.headers() });
        f.check((await response.json()).marker === marker && server.authorized(), "only own endpoint " + i);
        f.check((await other.job.state()).status === "active" && (await other.box.state()).status === "active", "foreign state intact " + i);
      }
      const docId = fixtures[0].docId, latest = id();
      await seedDoc(f, first, latest, { docId, expectedVersion: 1 });
      await updateDoc({ userId: first.userId, organizationId: first.orgId }, docId, { visibility: "public" });
      const view = await readDocHtml({ docId, blobs: store });
      f.check(!view.member && view.version.number === 2 && Buffer.from(view.bytes).toString().includes(latest), "latest anonymous view");
      f.check(await refused(() => readDocHtml({ docId, version: 1, blobs: store }), /not_found/), "no anonymous history");
    });
  },
});
