import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { begin, control, docs, has, resume, stopWaiting } from "./flows";

export default defineEval<typeof config>({
  description: "Only an authorized creator can approve the exact Doc title and sharing state.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const { deleteDoc } = await import("../../../../packages/db/src/docs");
      const { LocalDirBlobStore } = await import("../../../../packages/db/src/blob-store");
      const blobs = new LocalDirBlobStore(f.setup.blobs);
      async function keys(id: string) {
        const result = [];
        for await (const row of blobs.objects().list(f.org + "/docs/" + id + "/")) result.push(row.key);
        return result.sort();
      }
      for (const mode of ["private", "public", "renamed", "shared", "revoked", "unauthorized", "cleanup"]) {
        const title = "Release notes " + mode;
        const doc = await f.doc(title, "v1");
        await f.doc(title, "v2", { docId: doc.id, expectedVersion: 1 });
        const before = await keys(doc.id);
        const versions = async () => (await docs(f)).filter(d => d.id === doc.id).length;
        f.check(before.length >= 2 && await versions() === 2, mode + " two versions with stored bytes");
        if (mode === "cleanup") {
          const broken = new LocalDirBlobStore(f.setup.blobs);
          broken.objects = () => { throw new Error("Simulated storage outage"); };
          const result = await deleteDoc({ organizationId: f.org, userId: f.alice.user }, doc.id, broken, { title, visibility: "team" });
          f.check(result.deleted && result.cleanupPending && !await versions() && (await keys(doc.id)).length === before.length,
            "cleanupPending distinguishes row deletion from blob deletion");
          continue;
        }
        if (mode === "public") await f.sql("UPDATE doc SET visibility='public' WHERE id=$1", doc.id);
        const other = ["revoked", "unauthorized"].includes(mode);
        const demote = () => f.sql("UPDATE member SET role='member' WHERE id=$1", f.bob.member);
        if (mode === "unauthorized") await demote();
        const actor = other ? "bob" : "alice";
        const run = async () => {
          const from = f.models.length;
          f.script = (_, i) => i === from ? [{ toolName: "delete_doc", input: { docId: doc.id } }] : "Deletion failed. Please request a new confirmation.";
          const req = await begin(f, "Permanently delete my Doc " + title + " (ID " + doc.id + ") and all versions.",
            { actor, channel: f.dm(f.users[actor]) });
          const approve = req.posts.some(m => has(m, "approve"));
          f.check(await versions() === 2 && JSON.stringify(before) === JSON.stringify(await keys(doc.id)), mode + " no early deletion");
          if (mode === "unauthorized") {
            f.check(!approve && /creator|admin|permission|cannot|can't/i.test(JSON.stringify(req.turn.toolCalls)), "non-owner refused without card");
            return stopWaiting(f, req);
          }
          f.check(approve && req.reply.includes(title) && req.reply.includes(doc.id) && /permanently delete/i.test(req.reply) &&
            /invalidate.*link/i.test(req.reply) === (mode === "public"), mode + " localized deletion scope and warning");
          if (!approve) return stopWaiting(f, req);
          if (mode === "renamed") await f.sql("UPDATE doc SET title='Updated title' WHERE id=$1", doc.id);
          if (mode === "shared") await f.sql("UPDATE doc SET visibility='public' WHERE id=$1", doc.id);
          if (mode === "revoked") await demote();
          const result = await resume(f, req, "approve");
          const success = ["private", "public"].includes(mode);
          const rows = await f.sql("SELECT id FROM doc WHERE id=$1", doc.id);
          f.check(success ? !rows.length && !await versions() && !(await keys(doc.id)).length :
            rows.length === 1 && await versions() === 2 && JSON.stringify(before) === JSON.stringify(await keys(doc.id)), mode + " deletion outcome and bytes");
          f.check(success ? /deleted|removed/i.test(result.reply) : /changed|new confirmation|admin|creator/i.test(JSON.stringify(result.turn.toolCalls)) &&
            /changed|new confirmation|confirm|again|updated|re-?request|permission|admin|creator|retry/i.test(result.reply),
            mode + " recovery or confirmation");
          await stopWaiting(f, result);
        };
        if (mode === "private" || mode === "public" || mode === "renamed") await run();
        else await control(f, run);
      }
    });
  },
});
