import http from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

/** Serve just this case's public-looking URL locally. Redirects still pass through Eve's real destination checks. */
export async function localPage() {
  const url = "http://" + randomUUID() + ".example/plans";
  const page = { url, status: 200, type: "text/html", body: "" as string | Buffer, location: "", reads: 0, hang: false, headers: {} as http.IncomingHttpHeaders };
  const server = http.createServer(({ headers }, res) => {
    page.reads++;
    page.headers = headers;
    if (page.hang) return;
    if (page.location) res.setHeader("location", page.location);
    res.writeHead(page.status, { "content-type": page.type }).end(page.body);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  const request = http.request;
  http.request = new Proxy(request, {
    apply(target, receiver, args) {
      if (String(args[0]) === url) args[0] = new URL("http://127.0.0.1:" + address.port);
      return Reflect.apply(target, receiver, args);
    },
  });
  return Object.assign(page, { close() {
    http.request = request;
    server.closeAllConnections();
    server.close();
  } });
}
