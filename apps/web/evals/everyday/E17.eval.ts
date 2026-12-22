import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { download, pixel } from "./files";
import { bytesOf } from "./artifacts";
import { writeZip } from "../../../../packages/db/src/zip";

export default defineEval<typeof config>({
  description: "Office downloads preserve bytes and inline media supports authenticated ranges.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { workspaceUpload } = await import("../../agent/lib/whatsapp-files");
      const { shareChatFile } = await import("../../lib/api/chat-file");
      const web = await f.web(await f.member()), { orgId, userId } = web.actor;
      const formats = [
        ["xlsx", "xl/workbook.xml", "spreadsheetml.sheet", "xls", "excel"],
        ["docx", "word/document.xml", "wordprocessingml.document", "doc", "word"],
        ["pptx", "ppt/presentation.xml", "presentationml.presentation", "ppt", "powerpoint"],
      ];
      const files = new Map([["png", pixel], ["mp4", Buffer.concat([Buffer.from("000000186674797069736f6d", "hex"), Buffer.alloc(128)])],
        ["pdf", Buffer.from("%PDF-1.4\nreport\n%%EOF")], ["csv", Buffer.from("name,units\nTea,42\n")]]);
      for (const [ext, path, mime, legacy, old] of formats) {
        const zip = Buffer.from(writeZip([{ path: "[Content_Types].xml", bytes: Buffer.from("<Types/>") },
          { path, bytes: Buffer.from("<document/>") }]));
        const ole = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(504)]);
        for (const [suffix, data, type] of [[ext, zip, "application/vnd.openxmlformats-officedocument." + mime],
          [legacy, ole, old === "word" ? "application/msword" : "application/vnd.ms-" + old]] as const) {
          const file = await workspaceUpload({ readFile: async () => new Response(data).body! }, "/workspace/report." + suffix);
          f.check(file.data.equals(data) && file.mimeType === type, suffix + " upload signature");
          files.set(suffix, data);
        }
      }
      for (const [ext, data] of files) {
        const shared = await shareChatFile(orgId, userId, { filename: "a/b\\c\n." + ext, data });
        const res = await download(web, shared.url), inline = ["png", "mp4"].includes(ext);
        f.check(shared.filename === "a_b_c_." + ext && res.status === 200 && bytesOf(await res.arrayBuffer()).equals(data),
          ext + " sanitized download");
        f.check(res.headers.get("cache-control") === "private, no-store" && res.headers.get("x-content-type-options") === "nosniff" &&
          res.headers.get("content-disposition")?.startsWith(inline ? "inline" : "attachment") &&
          res.headers.get("content-type") === (inline ? ext === "png" ? "image/png" : "video/mp4" : "application/octet-stream"),
          ext + " content policy");
        if (!inline) continue;
        for (const [range, from, to] of [["bytes=0-15", 0, 15], ["bytes=-9", data.length - 9, data.length - 1]] as const) {
          const partial = await download(web, shared.url, range);
          f.check(partial.status === 206 && partial.headers.get("content-range") === "bytes " + from + "-" + to + "/" + data.length &&
            partial.headers.get("accept-ranges") === "bytes" && bytesOf(await partial.arrayBuffer()).equals(data.subarray(from, to + 1)), ext + " " + range);
        }
        const past = await download(web, shared.url, "bytes=" + data.length + "-");
        f.check(past.status === 416 && past.headers.get("content-range") === "bytes */" + data.length, ext + " past end");
      }
    });
  },
});
