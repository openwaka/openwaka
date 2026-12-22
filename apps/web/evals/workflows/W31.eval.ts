import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { api } from "../everyday/fixture";
import { seedDoc, blobs } from "../user-cases/storage";
import { confirm } from "../user-cases/mail";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Rename and sharing changes commit together and invalidate a pending delete.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { readDocSource } = await import("../../../../packages/db/src/docs");
      const actor = await f.member(), web = await f.web(actor), title = "Monthly notes";
      const { doc: { id: docId } } = await seedDoc(f, actor, "First", { title });
      await seedDoc(f, actor, "Second", { docId, expectedVersion: 1 });
      const current = async () => (await f.sql("SELECT title, visibility FROM doc WHERE id=$1", docId))[0];
      const patch = (body: object) => api(web, "docs/[docId]", "PATCH", body, { docId });
      const pending = await web.park([{ toolName: "delete_doc", input: { docId } }], "Remove notes");
      f.check(pending.request.prompt.includes(title), "delete originally identifies team title");
      await collect(f, async (sink, flush) => {
        const data = { title: "Revised notes", visibility: "public" };
        const denied = await patch(data);
        f.check(denied.status === 400 && (await denied.json()).error === "public_confirmation_required", "public consent required");
        f.check(await current(), "unconfirmed change is atomic", { title, visibility: "team" });
        for (let i = 0; i < 2; i++) f.check((await patch({ ...data, confirmPublic: true })).ok, "confirmed request " + i);
        f.check(await current(), "both fields persisted", data);
        await confirm(web, pending.session, "stale deletion");
        for (const [index, expected] of ["First", "Second"].entries()) {
          const source = await readDocSource({ docId, userId: actor.userId, blobs: await blobs(f), version: index + 1 });
          f.check(Buffer.from(source.source).toString() === expected, "stale confirmation retains version " + (index + 1));
        }
        f.check((await patch({ visibility: "team" })).ok && (await current()).visibility === "team", "revoke sharing");
        await flush();
        const changes = sink.events.filter(e => e.event === "waka_doc_visibility_changed");
        f.check(changes.map(e => [e.properties.from_scope, e.properties.to_scope]), "one event per transition",
          [["team", "public"], ["public", "team"]]);
      });
    });
  },
});
