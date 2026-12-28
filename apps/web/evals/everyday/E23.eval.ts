import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bash } from "./files";
import { record, type Fields } from "../slack/assertions";
import { blobs } from "../user-cases/storage";
import { everyday, turn } from "./fixture";

export default defineEval<typeof config>({
  description: "Doc revisions distinguish omitted, identical and explicitly removed attachments.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { readDocSource } = await import("../../../../packages/db/src/docs");
      const web = await f.web(await f.member()), storage = await blobs(f);
      const publish = (input: Fields) => [{ toolName: "publish_doc", input }];
      const source = "# Dispatch\n\nFour crates", data = "site,units\nPort,4\n";
      const first = await turn(web, [bash("printf 'site,units\\nPort,4\\n' > data.csv"),
        publish({ title: "Dispatch", markdown: source, attachments: [{ path: "data.csv", name: "data.csv" }] })], "Publish");
      const created = record(first.observed.toolCalls.find(c => c.name === "publish_doc")?.output);
      const docId = String(created.docId);
      f.check(created.version === 1 && created.visibility === "team" && created.changed, "team v1");
      const read = await turn(web, [[{ toolName: "read_doc", input: { docId } }]], "Check out");
      const draft = record(read.observed.toolCalls[0]?.output);
      const path = String(draft.path), attachment = String(record((draft.attachments as Fields[])[0]).path);
      if (!/^\/workspace\/drafts\/docs\/[a-z0-9/-]+\/source\.md$/i.test(path) ||
        attachment !== path.replace(/source\.md$/, "attachments/data.csv")) throw new Error("Invalid checkout paths");
      const inspected = await turn(web, [bash("cat " + path + " && printf '\\n' && cat " + attachment)], "Inspect draft");
      const stdout = String(record(inspected.observed.toolCalls[0]?.output).stdout);
      f.check(stdout.includes(source) && stdout.endsWith(data) && draft.version === 1, "staged source and CSV");
      const edited = source + " confirmed";
      for (const [expectedVersion, input, number] of [[1, { markdownPath: path, attachments: [{ path: attachment, name: "data.csv" }] }, 1],
        [1, { markdown: edited }, 2], [2, { markdown: edited, attachments: [] }, 3]] as const) {
        const result = await turn(web, [publish({ docId, expectedVersion, ...input })], "Revision " + number);
        const output = record(result.observed.toolCalls[0]?.output);
        const found = await readDocSource({ docId, userId: web.actor.userId, blobs: storage });
        f.check(output.version === number && output.changed === (number !== 1) && found.currentVersion === number &&
          Buffer.from(found.source).toString() === (number === 1 ? source : edited), "source and version " + number);
        f.check(found.attachments.map(a => [a.path, Buffer.from(a.bytes).toString()]), "CSV state " + number,
          number === 3 ? [] : [["attachments/data.csv", data]]);
      }
      for (const extra of [{ title: "Replace" }, { markdownPath: path }]) {
        const result = await turn(web, [publish({ docId, expectedVersion: 3, markdown: "Invalid", ...extra })], "Reject " + Object.keys(extra)[0]);
        const call = result.observed.toolCalls[0], reason = record(call?.output);
        f.check(call?.name === "publish_doc" && call.status === "rejected" && reason.code === "TOOL_EXECUTION_DENIED" &&
          String(reason.message).includes(Object.keys(extra)[0]) && !result.open.length, "invalid update denied " + Object.keys(extra)[0]);
      }
      f.check((await readDocSource({ docId, userId: web.actor.userId, blobs: storage })).currentVersion, "no invalid revision", 3);
    });
  },
});
