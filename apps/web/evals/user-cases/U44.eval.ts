import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, protocol, webSession } from "./fixture";
import { fill, upload } from "./storage";
import { scheduledTools, task } from "./schedules";
import { memory } from "./shared";
import { tool } from "./tools";
import { MemoryDocumentConflictError } from "eve/memory/file";

export default defineEval<typeof config>({
  description: "Last task slot, last upload bytes and concurrent file-memory updates.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const owner = await f.member();
      for (let i = 0; i < 4; i++) await task(f, owner);
      const requests = await Promise.all(["North", "South"].map(async title => {
        const session = await webSession(owner);
        return tool(f, session, (await scheduledTools(f, session)).schedule_task, { title, instruction: "Check delivery.",
          kind: "once", at: new Date(Date.now() + 3600000).toISOString().slice(0, 16), visibility: "personal" });
      }));
      f.check(await Promise.all(requests.map(op => op.request())), "both requests see a free slot", ["not-applicable", "not-applicable"]);
      const result = await Promise.all(requests.map(op => op.execute()));
      f.check(result.filter(r => r.ok).length, "one new unapproved task", 1);
      f.check((await f.sql('SELECT 1 FROM reminder WHERE "organizationId"=$1 AND status=\'active\'', owner.orgId)).length, "five tasks", 5);
      f.check(await requests[0].request(), "sixth needs consent", "user-approval");
      const first = await f.member(), second = await f.teammate(first.orgId);
      const list = await fill(f, first, 6144);
      const users = await Promise.all([first, second].map(a => f.web(a)));
      const results = await Promise.all(users.map((user, i) => upload(user, Buffer.alloc(4096, i))));
      f.check(results.map(r => r.status).sort(), "one upload, one quota refusal", [200, 507]);
      const files = await list();
      f.check(files.reduce((n, file) => n + file.size, 0) === 48 * 1024 ** 2 - 2048 &&
        !files.some(file => file.key.includes("upload-parts")), "no excess bytes or dangling parts");
      const account = await f.member();
      const a = await memory(f, await webSession(account), "personal"), b = await memory(f, await webSession(account), "personal");
      const original = id();
      await a.save(original);
      const versions = await Promise.all([a.read(), b.read()]);
      f.check(a.key === b.key && !!versions[0] && versions[0].version === versions[1]?.version, "writers read one version");
      const race = await Promise.allSettled(versions.map(v => a.backend.write({ key: a.key, expectedVersion: v!.version,
        content: v!.content.replace(original, original + " retained"), signal: f.signal })));
      f.check(race.filter(r => r.status === "fulfilled").length === 1 && race.some(r => r.status === "rejected" &&
        MemoryDocumentConflictError.is(r.reason)), "one commit and one ETag conflict");
      const facts = [id(), id()];
      await Promise.all([a.save(facts[0]), b.save(facts[1])]);
      const saved = await a.read();
      f.check([original, ...facts].every(value => saved?.content.includes(value)), "native retries retain all acknowledged facts");
    });
  },
});
