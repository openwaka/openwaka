import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { chatFileRefs } from "../../lib/chat-file-links";
import { visible } from "../user-cases/live";
import { digest } from "../user-cases/live-files";
import { done, parse } from "../everyday/live";
import { download } from "../everyday/files";
import { archive, office } from "../everyday/artifacts";
import { record } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Reopen two delivered workbooks and verify expanded formulas and unchanged notes.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), note = "Unaudited regional revenue";
      const data = [["North", 145, 230, 335, 420], ["South", 170, 215, 265, 310]] as const;
      f.allow("send_file");
      const files = [];
      for (const revised of [false, true]) {
        const before = new Set((await web.history()).messages.map(m => m.id));
        const turn = await f.post(web, revised ?
          "Now add Q4 (North 420 and South 310) before Total, extend both SUM formulas, retain the note and formatting, and send the updated workbook with a download link. Tell me both new totals." :
          "Send me rev_2026.xlsx with a download link. Use columns Region, Q1, Q2, Q3, Total in order with a bold header and SUM formulas. North: 145, 230, 335. South: 170, 215, 265. Add this note below the table: " + note);
        const sends = done(turn, "send_file"), url = record(sends[0]?.output).url;
        const response = typeof url === "string" ? await download(web, url) : undefined;
        const bytes = response?.ok ? Buffer.from(await response.arrayBuffer()) : undefined;
        if (typeof url === "string") f.urls(url);
        const hash = bytes && digest(bytes);
        const book = parse(f, "workbook", bytes, b => {
          const sheet = office(b, "xlsx")[0], rows = sheet.rows ?? [], parts = archive(b);
          const xml = parts.get(sheet.path)!.bytes.toString();
          const values = rows.map(row => row.map(c => c.value));
          const last = revised ? "E" : "D";
          const header = rows.find(row => row[0]?.value === "Region");
          const cell = (ref: string) => new RegExp('<c\\b[^>]*\\br="' + ref + '"[^>]*>[\\s\\S]*?</c>').exec(xml)?.[0] ?? "";
          const styles = parts.get("xl/styles.xml")?.bytes.toString() ?? "";
          const match = data.map(([name, ...numbers]) => {
            const row = rows.find(r => r[0]?.value === name) ?? [], index = row[0]?.ref?.slice(1);
            const wanted = numbers.slice(0, revised ? 4 : 3), total = wanted.reduce<number>((a, b) => a + b, 0);
            const formula = cell((revised ? "F" : "E") + index);
            const cache = /<v>([^<]+)<\/v>/.exec(formula)?.[1];
            return { name, total, preserved: rows.filter(r => r[0]?.value === name).length === 1 &&
              wanted.every((n, i) => row[i + 1]?.ref === String.fromCharCode(66 + i) + index && Number(row[i + 1].value) === n),
              sum: new RegExp("<f[^>]*>SUM\\(B" + index + ":" + last + index + "\\)</f>", "i").test(formula.replace(/[\s$]/g, "")) &&
                (!cache || Number(cache) === total) };
          });
          return { match, header: header?.map(c => c.value).join(",") === "Region,Q1,Q2,Q3," + (revised ? "Q4," : "") + "Total" &&
            header.every(c => / s="[1-9]\d*"/.test(cell(c.ref!))) && /<b[ />]/.test(styles),
            note: values.flat().includes(note), valid: !/ t="e"|#REF!|#NAME\?/.test(xml) };
        });
        // The Web channel appends the download card when settling the turn.
        const reply = visible((await web.history()).messages.filter(m => !before.has(m.id))).join("\n");
        files.push({ book, hash, linked: typeof url === "string" && sends.length === 1 && !!hash &&
          url.includes("/" + hash + "/") && chatFileRefs(reply, null, f.setup.slack.origin)
            .some(ref => ref.kind === "file" && ref.href === url), reply, modelText: turn.reply });
      }
      const [first, second] = files;
      f.check(first.linked && second.linked && first.hash !== second.hash, "distinct verified downloads linked in each reply");
      f.check(files.every(v => v.book?.header && v.book.note && v.book.valid), "preserved styled headers and footnote without errors");
      f.check(files.every(v => v.book?.match.every(row => row.preserved)), "all quarterly cells preserved by region");
      f.check(first.book?.match.every(r => r.sum), "original Q1 to Q3 SUM ranges");
      f.check(second.book?.match.every(r => r.sum), "extended Q1 to Q4 SUM ranges");
      f.t.log(f.scrub({ workbooks: files }));
      f.grade("Add North 420 and South 310 in Q4. New totals North 1130, South 960. Preserve prior data and note.",
        files, { revision: "Does the second handoff accurately describe the revision and give both correct totals with the updated file?" });
    });
  },
});
