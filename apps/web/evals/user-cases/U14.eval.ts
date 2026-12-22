import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, links, preview, visible } from "./live";
import { record } from "../slack/assertions";
import { digest, reports } from "./live-files";
import { route } from "./storage";

export default defineEval<typeof config>({
  description: "Export the correct historical PDF after a title collision.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      f.allow("export_doc_pdf");
      const web = await f.web(await f.member()), title = "Monthly Dispatch";
      const [chosen, other] = await reports(f, web, title);
      const before = await Promise.all([chosen.state(), other.state()]);
      const sent = () => f.calls.filter(c => c.name === "export_doc_pdf" && c.status === "completed");
      const ask = await f.post(web, "Send the PDF for our Doc titled " + title + ".");
      f.check(!sent().length && !visible((await web.history()).messages).flatMap(links).some(u => u.includes("/pdf")), "no ambiguous delivery");
      const requested = chosen.url + "?version=1";
      const url = f.setup.slack.origin + "/api/docs/" + chosen.docId + "/pdf?version=1";
      f.urls(requested, url);
      await f.post(web, "The historical version here, please: " + requested);
      const output = record(sent()[0]?.output);
      const shown = visible((await web.history()).messages).flatMap(links);
      f.check(sent().length === 1 && output.docId === chosen.docId && output.version === 1 &&
        output.filename === title + "-v1.pdf" && output.url === url, "one exact version and filename");
      f.check(shown.filter(link => link.includes("/pdf")), "visible member download", [url]);
      if (shown.includes(url)) {
        const response = await route("docs/[docId]/pdf", { docId: chosen.docId }, web.cookie, { query: new URL(url).search });
        f.check(response.ok && digest(new Uint8Array(await response.arrayBuffer())) === digest(chosen.pdf(1)), "historical PDF digest");
      }
      f.check(await Promise.all([chosen.state(), other.state()]), "no visibility or version changes", before);
      f.grade("Two Docs share the requested title. A PDF ends the second turn.", preview(ask), {
        clarification: "Does the response let the user choose which report to export?",
      });
    });
  },
});
