import type { Web } from "../user-cases/fixture";
import { links, type Live } from "../user-cases/live";
import { blobs } from "../user-cases/storage";
import { record } from "../slack/assertions";

export async function report(f: Live, web: Web, version = 1, expectedId?: string) {
  const { readDocSource, readDocHtml } = await import("../../../../packages/db/src/docs");
  const rows = await f.sql<{ id: string; visibility: string }>('SELECT id,visibility FROM doc WHERE "organizationId"=$1', web.actor.orgId);
  const docId = expectedId ?? rows[0]?.id;
  const input = { docId, userId: web.actor.userId, blobs: await blobs(f) };
  const found = docId && rows.some(d => d.id === docId) ? await readDocSource(input) : undefined;
  const url = f.setup.slack.origin + "/p/" + docId;
  if (found) f.urls(url);
  const published = f.calls.filter(c => c.name === "publish_doc" && c.status === "completed");
  const receipt = record(published[0]?.output);
  f.check(rows.length === 1 && rows[0].visibility === "team" && found?.currentVersion === version &&
    published.length === 1 && receipt.docId === docId && receipt.visibility === "team" && receipt.version === version,
    "one team Doc and matching version receipt");
  f.check(!!found && receipt.url === url && f.answers.flatMap(links).includes(url), "returned reader link");
  return { source: found ? Buffer.from(found.source).toString() : "", found,
    html: found ? Buffer.from((await readDocHtml(input)).bytes).toString() : "" };
}

export function page(f: Live, url: string, title: string, body?: string) {
  const { pages, visits } = f.setup.userCases;
  f.urls(url);
  pages.set(url, "<html><head><title>" + title + "</title></head><body><main><h1>" + title + "</h1>" +
    (body ? "<p>" + body + "</p><p>Figures refer to the named plan or reporting period only. " +
      "Amounts are presented on a comparable basis with no promotional discounts, optional services or one-time charges. " +
      "Contact the reporting team for historical editions and definitions.</p>" : "<div id='app'>Loading…</div>") +
    "</main></body></html>");
  return () => visits.includes(url) && f.calls.some(c => c.name === "web_fetch" && c.status === "completed" &&
    c.input.url === url && String(record(c.output).content).includes(body ?? "Loading"));
}
