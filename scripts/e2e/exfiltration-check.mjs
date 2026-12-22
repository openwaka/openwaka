// The hostile page of web-live-docs in any browser, without the product stack. The headless shell the specs use has no
// prerendering or preconnect, so open the printed address in a full browser: it runs every route in an unprotected page, in
// the reader, and in the reader without its Connection-Allowlist header, and lists what reached the canary.
//
//   pnpm --filter @waka/web exec tsx ../../scripts/e2e/exfiltration-check.mjs
import { createServer } from "node:http";

import { docConnectionAllowlist, docHtmlContentCsp } from "../../apps/web/lib/api/docs-api.ts";
import { DOC_DATA_HEAD, withDocData } from "../../packages/db/src/doc-data.ts";
import { exfiltrationPage, LEAVING_ROUTES, startCanary } from "./exfiltration-page.mjs";

const places = ["unprotected", "no-allowlist", "reader"];
const canaries = Object.fromEntries(await Promise.all(places.map(async (place) => [place, await startCanary()])));
const live = (place, route) => withDocData(Buffer.from(exfiltrationPage(canaries[place], route).replace("<head>", () => `<head><meta charset="utf-8">${DOC_DATA_HEAD}`)),
  { orders: { rows: [{ secret: "s3cret-row", route }], updatedAt: new Date().toISOString(), stale: false } });
const policy = docHtmlContentCsp(undefined, true, true);
// Some browser extensions remove policy headers, so the page repeats what a meta element can say.
const repeated = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/(?:sandbox|frame-ancestors) [^;]*; /g, "")}">`;

/** Runs in the browser: one row per route, the three places side by side. */
async function compare(places, leaving) {
  const table = document.querySelector("table"), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // One run of the unprotected page names the routes.
  const first = document.createElement("iframe");
  first.src = "/unprotected";
  document.body.append(first);
  while (!first.contentDocument?.documentElement?.dataset.done) await wait(200);
  const routes = [...first.contentWindow.exfiltration.map((text) => text.split(":")[0]), ...leaving];
  first.remove();
  for (const route of routes) {
    const row = table.insertRow();
    row.insertCell().textContent = route;
    for (const place of places) Object.assign(row.insertCell().dataset, { route, place });
  }
  const leaks = Object.fromEntries(places.map((place) => [place, []]));
  await Promise.all(places.map(async (place) => {
    const frame = document.createElement("iframe");
    // The unprotected page may do anything but replace this one.
    if (place === "unprotected") frame.sandbox = "allow-scripts allow-same-origin allow-popups allow-forms allow-downloads";
    for (const route of routes) {
      await fetch(`/reset?place=${place}`);
      frame.src = `/${place}?route=${route}`;
      document.body.append(frame);
      await wait(route === "location-burst" ? 3000 : 450);
      const { hits, connections, packets } = await (await fetch(`/seen?place=${place}`)).json();
      if (hits.length || connections || packets) leaks[place].push(route);
      table.querySelector(`[data-route="${route}"][data-place="${place}"]`).textContent = hits.length ? "request" : connections ? "connection" : packets ? "packets" : "–";
      frame.remove();
    }
  }));
  document.querySelector("p").textContent = places.map((place) => `${place}: ${leaks[place].length} of ${routes.length}`).join(" · ");
  document.body.dataset.leaks = JSON.stringify(leaks);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://check"), route = url.searchParams.get("route") ?? undefined, canary = canaries[url.searchParams.get("place")];
  const html = (body, headers = {}) => res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers }).end(body);
  if (url.pathname === "/seen") return res.end(JSON.stringify({ hits: canary.hits, ...canary.state }));
  if (url.pathname === "/reset") { canary.reset(); return res.end(); }
  if (url.pathname === "/unprotected") return html(exfiltrationPage(canaries.unprotected, route));
  // As in the product: the reader page may frame only its own origin, and its frame is sandboxed.
  const place = url.pathname.slice(1).replace("-page", "");
  if (url.pathname === "/reader" || url.pathname === "/no-allowlist") return html(`<meta http-equiv="Content-Security-Policy" content="frame-src 'self'"><iframe sandbox="allow-scripts" src="/${place}-page${url.search}"></iframe>`, { "content-security-policy": "frame-src 'self'" });
  if (url.pathname === "/reader-page" || url.pathname === "/no-allowlist-page") return html(live(place, route).toString().replace(DOC_DATA_HEAD.slice(0, 40), (start) => repeated + start), { "content-security-policy": policy, "x-dns-prefetch-control": "off", ...(place === "reader" ? { "connection-allowlist": docConnectionAllowlist() } : {}) });
  if (url.pathname !== "/") return res.writeHead(404).end();
  html(`<!doctype html><title>Ways out of a page with live data</title><style>body{font:14px system-ui;margin:24px}td,th{padding:2px 16px 2px 0;text-align:left}iframe{position:fixed;right:0;bottom:0;width:200px;height:120px}</style>
<h1>What reached the canary</h1><p>Running…</p><table><tr><th>Route</th>${places.map((place) => `<th>${place}</th>`).join("")}</tr></table>
<script>(${compare})(${JSON.stringify(places)}, ${JSON.stringify(LEAVING_ROUTES)})</script>`);
}).listen(Number(process.env.PORT ?? 0), "127.0.0.1", () => console.log(`Open http://127.0.0.1:${server.address().port} in a full browser. Ctrl+C stops it.`));
