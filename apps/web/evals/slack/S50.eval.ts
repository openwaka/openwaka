import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { digest } from "./slack-api";
import { scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "Validate every attachment hop and byte limit before writing any sandbox or Slack file.",
  tags: ["slack-protocol"],
  timeoutMs: 240_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const { readCurrentSlackChannelFile } = await import("../../agent/lib/slack-channel-history");
      const { CHAT_FILE_LIMIT, workspaceUpload } = await import("../../agent/lib/whatsapp-files");
      const channel = f.rooms.room, { current } = await f.roomAuth(channel, f.ts());
      const limit = 25 * 1024 * 1024;
      f.check(CHAT_FILE_LIMIT, "25 MiB cap", limit);
      const writes: string[] = [];
      for (const [mode, error, requests] of [
        ["small", null, 1], ["exact", null, 1], ["metadata", "size limit", 0], ["declared", "size limit", 1],
        ["stream", "size limit", 1], ["html", "files:read", 1], ["missing", "information is unavailable", 0],
        ["fourth", "Too many Slack file redirects", 4], ["offsite", "Invalid Slack file URL", 1],
        ["credential", "Invalid Slack file URL", 1], ["downgrade", "Invalid Slack file URL", 1],
      ] as const) {
        const bytes = mode === "exact" ? Buffer.alloc(limit, 1) : mode === "stream" ? Buffer.alloc(limit + 1, 2) : Buffer.from("%PDF-1.7\nFixture\n");
        const info = f.file(channel, "brief.pdf", "application/pdf", bytes);
        if (mode === "metadata") info.size = limit + 1;
        if (mode === "declared") f.downloadResponses.set(info.id, { length: limit + 1 });
        if (mode === "stream") { info.size = 1; f.downloadResponses.set(info.id, { length: 0 }); }
        if (mode === "html") f.downloadResponses.set(info.id, { type: "text/html; charset=utf-8" });
        if (mode === "missing") f.faults.set("files.info", [{ error: "file_not_found" }]);
        if (mode === "fourth") {
          let prev = info;
          for (let i = 0; i < 4; i++) {
            const next = f.file(channel, "hop.pdf", "application/pdf", bytes);
            f.downloadResponses.set(prev.id, { status: 302, location: String(next.url_private) });
            prev = next;
          }
        }
        const host = mode === "offsite" ? "https://untrusted.example.test" : mode === "credential" ?
          "https://reader@files.slack.com" : mode === "downgrade" ? "http://files.slack.com" : null;
        if (host) f.downloadResponses.set(info.id, { status: 302, location: host + "/files-pri/" + info.id });
        const before = f.downloads.length, count = writes.length;
        let opened = false;
        const result = await readCurrentSlackChannelFile(current, { fileId: info.id }, { abortSignal: f.signal, getSandbox: async () => {
          opened = true;
          return { writeFiles: async ({ files }) => {
            for (const file of files) writes.push(digest(Buffer.from(file.content as Uint8Array)));
          } };
        } });
        f.check(f.downloads.length - before, mode + " only permitted downloads with expected bearer", requests);
        f.check(error ? !opened && result.error?.includes(error) && writes.length === count :
          result.size === bytes.length && writes.length === count + 1 && writes.at(-1) === digest(bytes), mode + " stable failure or intact sandbox write");
        f.files.delete(info.id);
      }
      const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(limit + 1)); c.close(); } });
      const failure = await workspaceUpload({ readFile: async () => stream }, "/team/workspace/report.csv").then(() => "", e => String(e));
      f.check(/25 MB/.test(failure), "outbound size error identifies limit");
      const file = "/team/workspace/large.csv";
      const generate = { toolName: "bash", input: { command: "truncate -s " + (limit + 1) + " large.csv" } };
      const outgoing = await scriptedTurn(f, [[generate], [{ toolName: "send_file", input: { path: file } }], "Please use a smaller export under 25 MB."]);
      outgoing.observed.calledTool("bash", { status: "completed" });
      f.check(outgoing.calls.at(-1)?.input.includes("25 MB") && !f.calls.some(c => /Upload|upload/.test(c.op)), "outbound tool rejects before upload");
      f.check(!/stack|\/tmp\/|\/team\/workspace/i.test(outgoing.reply) && /smaller/.test(outgoing.reply), "safe recovery on the wire");
    });
  },
});
