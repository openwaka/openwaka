import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, protocol, webSession } from "./fixture";
import { blobs, seedDoc } from "./storage";
import { room } from "./shared";
import { confirm } from "./mail";
import { refused, tool } from "./tools";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Concurrent Doc publication honors version, sharing state and editor authority.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { publishDocTool } = await import("../../agent/tools/docs");
      const { updateDoc, readDoc, readDocCarryForwardAttachments } = await import("../../../../packages/db/src/docs");
      const owner = await f.member(), editor = await f.teammate(owner.orgId, "admin");
      const actor = { organizationId: owner.orgId, userId: owner.userId };
      const source = id(), data = id(), { doc } = await seedDoc(f, owner, source, { attachment: data });
      const docId = doc.id;
      for (const expectedVersion of [1, 2]) {
        const gate = f.gate(), session = await webSession(owner);
        const op = tool(f, session, publishDocTool(), { docId, expectedVersion, markdownPath: "draft.md" }, id(), {
          getSandbox: async () => ({
            run: async () => ({ exitCode: 0, stdout: "/workspace/draft.md\n" }),
            readFile: async () => { await gate.hold(f.signal); return new Response("Stale source").body; },
          }),
        });
        f.check(await op.request(), "team policy v" + expectedVersion, "not-applicable");
        const stale = refused(() => op.execute(), expectedVersion === 1 ? /updated since you read/ : /visibility changed/);
        try {
          await bounded(gate.entered, "publication read", f.signal);
          if (expectedVersion === 1) await seedDoc(f, editor, "Winning source", { docId, expectedVersion, attachment: data });
          else await updateDoc({ organizationId: owner.orgId, userId: editor.userId }, docId, { visibility: "public" });
        } finally { gate.release(); }
        f.check(await stale, expectedVersion === 1 ? "version_conflict" : "visibility_conflict");
        f.check((await readDoc({ docId, userId: owner.userId })).version.number, "only winning edit v" + expectedVersion, 2);
      }
      const input = { docId, expectedVersion: 2, markdown: "Approved edit" }, web = await f.web(owner);
      const { request, session, turn } = await web.park([{ toolName: "publish_doc", input }], "Public edit");
      const fresh = tool(f, await webSession(owner, session.id), publishDocTool(), input, turn.toolCalls[0].callId);
      f.check(await fresh.request(), "public edit requires native consent", "user-approval");
      f.check(request.prompt.includes(doc.title) && request.prompt.includes("v2") && request.prompt === fresh.prompt(), "target facts retained");
      await confirm(web, session, "publication");
      const latest = await readDoc({ docId, userId: owner.userId });
      f.check(latest.doc.visibility === "public" && latest.version.number === 3, "one public revision");
      const carried = await readDocCarryForwardAttachments({ actor, docId, expectedVersion: 3, blobs: await blobs(f) });
      f.check(Buffer.from(carried.attachments[0].bytes).toString(), "original companion bytes", data);
      const { guest, slack } = await room(f);
      const member = { orgId: slack.org, userId: slack.alice.user, memberId: slack.alice.member };
      for (const ownerless of [true, false]) {
        const target = await seedDoc(f, member, id(), { ownerless });
        await updateDoc({ organizationId: slack.org, userId: slack.bob.user }, target.doc.id, { visibility: "public" });
        const op = tool(f, guest("priya"), publishDocTool(), { ...input, docId: target.doc.id, expectedVersion: 1 });
        const result = await op.request(), owned = ownerless ? "team Doc" : "member Doc";
        f.check(typeof result === "object" ? result.type : result, owned + " refused without an approval", "denied");
        f.check(await refused(() => op.execute(true), /could not be found|not_found/), owned + " refused at execution");
        f.check((await readDoc({ docId: target.doc.id, userId: slack.bob.user })).version.number, owned + " unchanged", 1);
      }
    });
  },
});
