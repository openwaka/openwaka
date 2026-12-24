import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { ToolContext } from "eve/tools";
import { webFetch } from "eve/tools/web_fetch";

const ctx = { abortSignal: new AbortController().signal } as ToolContext;

/** Answers every outgoing request from a local server, after Eve has checked the address it was asked for. */
async function serve(t: TestContext, listener: http.RequestListener) {
  const requests: string[] = [];
  const server = http.createServer(listener).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => { server.close(); });
  const { port } = server.address() as AddressInfo;
  const request = http.request;
  const local = (url: URL, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    requests.push(url.href);
    return request({ host: "127.0.0.1", port, path: url.pathname, method: options.method }, callback);
  };
  t.mock.method(http, "request", local as typeof http.request);
  t.mock.method(https, "request", local as typeof https.request);
  return requests;
}

test("web_fetch accepts public HTTP links and follows public HTTPS redirects", async (t) => {
  const requests = await serve(t, (request, response) => {
    if (request.url === "/catalog") return void response.end("Catalog");
    response.writeHead(302, { location: "https://shop.example/catalog" }).end();
  });
  const result = await webFetch.execute({ url: "http://shop.example/" }, ctx);
  assert.ok("content" in result);
  assert.equal(result.content, "Catalog");
  assert.deepEqual(requests, ["http://shop.example/", "https://shop.example/catalog"]);
});

test("web_fetch applies Eve's destination checks to HTTP and to redirect targets", async (t) => {
  const requests = await serve(t, (_request, response) => { response.writeHead(302, { location: "http://localhost/" }).end(); });
  for (const url of ["http://localhost/", "file:///catalog", "https://shop.example/"]) {
    await assert.rejects(async () => webFetch.execute({ url }, ctx), /URL must/);
  }
  assert.deepEqual(requests, ["https://shop.example/"]);
});
