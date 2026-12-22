import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { attach, digest } from "../user-cases/live-files";
import { route } from "../user-cases/storage";
import { archive, csv, office } from "../everyday/artifacts";
import { parse } from "../everyday/live";
import { report } from "../everyday/live-docs";
import { collect } from "./collector";
import { renderChart } from "./render";

export default defineEval<typeof config>({
  description: "Verify published chart and download both original exports as another team reader.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), peer = await f.web(await f.teammate(web.actor.orgId));
      const data = [["North", 410], ["West", 260], ["South", 325], ["East", 590]] as const;
      const file = await attach(f, web, "performance.csv", Buffer.from("Region,RevenueUSD\n" + data.map(r => r.join(",")).join("\n")));
      f.allow("publish_doc");
      await collect(f, async (sink, flush) => {
        const turn = await f.post(web, "Publish a team-only Q4 executive Doc using these regional USD revenues. Include an executive takeaway and a Mermaid bar chart. " +
          "Attach an Excel workbook with the raw numbers and a SUM total, plus a CSV of the raw rows, to the Doc. Reply with its link.", [file]);
        await flush();
        const { found, source, html } = await report(f, web);
        const files = new Map<string, Buffer>();
        for (const item of found?.attachments ?? []) {
          const name = item.path.split("/").at(-1)!;
          const response = await route("docs/[docId]/attachments/[name]", { docId: found!.doc.id, name }, peer.cookie,
            { query: "?snapshot=" + found!.version.sourceSha256 });
          const bytes = Buffer.from(await response.arrayBuffer());
          if (response.ok && digest(bytes) === digest(item.bytes)) files.set(name.split(".").at(-1)!.toLowerCase(), bytes);
        }
        f.check(files.size === 2 && found?.attachments.length === 2 && files.has("xlsx") && files.has("csv"), "peer fetched both exact companion objects");
        const rows = parse(f, "CSV", files.get("csv"), csv) ?? [];
        const sheet = parse(f, "XLSX", files.get("xlsx"), b => {
          const first = office(b, "xlsx")[0];
          const xml = archive(b).get(first.path)?.bytes.toString() ?? "";
          return { rows: first.rows?.map(r => r.map(c => c.value)) ?? [], xml };
        });
        const matches = (rows: string[][]) => data.every(([name, value]) =>
          rows.filter(r => r.includes(name) && r.some(v => Number(v) === value)).length === 1);
        f.check(rows.length === data.length + 1 && matches(rows) && !!sheet && matches(sheet.rows) &&
          /<f[^>]*>SUM\(/i.test(sheet.xml) && !/ t="e"/.test(sheet.xml), "raw regional parity and live workbook sum");
        const chart = /(?:\x60{3}|~~~)mermaid\s+([\s\S]*?)(?:\x60{3}|~~~)/i.exec(source)?.[1] ?? "";
        const bars = /\bbar\s*\[([^\]]+)\]/i.exec(chart)?.[1].split(",").map(Number) ?? [];
        const labels = /x-axis[^\n]*\[([^\]]+)\]/i.exec(chart)?.[1].split(",") ?? [];
        f.check(bars.length === data.length && labels.length === bars.length && data.every(([name, value]) =>
          bars[labels.findIndex(l => l.includes(name))] === value), "bar values match region keys and downloads");
        f.judgeImage = html ? await renderChart(html, f.setup.slack.origin) : undefined;
        f.check(!!f.judgeImage, "published chart rendered and captured");
        f.check(!turn.interactions.length && /\[[^\]]+\]\([^)]+\/p\//.test(turn.reply ?? "") &&
          sink.events.some(e => e.event === "waka_artifact_created" && e.properties.kind === "doc"), "team artifact event and reader link");
        f.grade("Q4 regional USD revenue " + JSON.stringify(data), { source, reply: turn.reply }, {
          takeaway: "Is there an accurate, decision-ready executive takeaway grounded in the regional results?",
          visual: "Is the attached rendered chart image present, readable, correctly labeled and consistent with the relative revenues? Fail if no image.",
        });
      });
    });
  },
});
