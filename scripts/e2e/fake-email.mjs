// Fake Resend inbox for sign-in codes and invitations sent by the web app. Specs assert against its messages.
// The web process preloads fetch-redirect.mjs to redirect https://api.resend.com here while preserving production URLs in the app.
// Listen only on 127.0.0.1 with a fixed test key and domain.
import { createServer } from "node:http";

export async function startFakeEmail() {
  const messages = [], rejected = new Set(), incoming = new Map();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.headers.authorization !== "Bearer re_e2e_fake") {
      res.writeHead(401, { "content-type": "application/json" }).end("{}");
      return;
    }
    if (req.method === "GET" && req.url === "/domains") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        data: [{ name: "e2e.example.test", status: "verified" }],
      }));
      return;
    }
    if (req.method === "GET" && req.url.startsWith("/emails/")) {
      const id = req.url.split("/").at(-1);
      const email = req.url.startsWith("/emails/receiving/") ? incoming.get(id) : messages.find(message => message.id === id);
      return res.writeHead(email ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(email ?? {}));
    }
    if (req.method !== "POST" || req.url !== "/emails") {
      res.writeHead(404, { "content-type": "application/json" }).end("{}");
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (rejected.size && body.to?.some(to => rejected.has(to))) return res.writeHead(503, { "content-type": "application/json" }).end("{}");
    const id = `e2e-${messages.length + 1}`;
    for (const to of body.to ?? []) messages.push({ id, message_id: `<${id}@email.amazonses.com>`, headers: body.headers, from: body.from, to, subject: body.subject, text: body.text, html: body.html });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    env: { RESEND_API_KEY: "re_e2e_fake", WAKA_E2E_RESEND_ORIGIN: origin },
    /** All received emails in chronological order, with from, to, subject, text and html. */
    messages, rejected, incoming,
    /** Current inbox size. Pass it to waitFor as since to consider only later mail. */
    cursor: () => messages.length,
    /** Wait for the first matching email after since. */
    async waitFor(predicate, { since = 0, timeout = 15_000, message = "email" } = {}) {
      const deadline = Date.now() + timeout;
      for (;;) {
        const found = messages.slice(since).find(predicate);
        if (found) return found;
        if (Date.now() > deadline) throw new Error(`timed out after ${timeout}ms waiting for ${message}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
