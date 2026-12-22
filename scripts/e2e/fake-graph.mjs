import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";

export function graphFixture({ PHONE_NUMBER_ID, DISPLAY_NUMBER, APP_SECRET, ACCESS_TOKEN }) {
  function body(from, text) {
    const scoped = from.includes(".");
    return JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "WABA_E2E", changes: [{ field: "messages", value: {
        messaging_product: "whatsapp",
        metadata: { display_phone_number: DISPLAY_NUMBER, phone_number_id: PHONE_NUMBER_ID },
        contacts: [{ profile: { name: "Test Member" }, ...(scoped ? { user_id: from } : { wa_id: from }) }],
        messages: [{ ...(scoped ? { from_user_id: from } : { from }), id: `wamid.E2E.${randomUUID()}`,
          timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }],
      } }] }],
    });
  }

  function headers(raw, secret = APP_SECRET) {
    const signature = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
    return { "content-type": "application/json", "x-hub-signature-256": signature };
  }

  async function post(url, raw, { secret = APP_SECRET } = {}) {
    const res = await fetch(url, { method: "POST", headers: headers(raw, secret), body: raw });
    await res.text();
    return { status: res.status };
  }

  async function startMockGraph() {
    const requests = [], media = new Map(), failures = new Map();
    let n = 0;
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      const json = (req.headers["content-type"] ?? "").includes("json") && text ? JSON.parse(text) : null;
      requests.push({ method: req.method, path: req.url, text, auth: req.headers.authorization === `Bearer ${ACCESS_TOKEN}`, json });
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") {
        const id = req.url.split("/").at(-1);
        const file = media.get(id);
        if (file && req.url.startsWith("/bytes/")) {
          res.setHeader("content-type", file.type);
          return res.end(file.bytes);
        }
        if (file) return res.end(JSON.stringify({ id, mime_type: file.type, file_size: file.bytes.length,
          url: `http://127.0.0.1:${server.address().port}/bytes/${id}` }));
      }
      if (req.method === "POST" && /^\/v[\d.]+\/[^/]+\/messages$/.test(req.url ?? "")) {
        if (json?.status === "read") return res.end(JSON.stringify({ success: true }));
        const recipient = json?.to ?? json?.recipient;
        const fail = failures.get(recipient);
        const failure = fail && await fail(json);
        if (typeof failure === "number") {
          res.writeHead(400);
          return res.end(JSON.stringify({ error: { message: "Message rejected", type: "OAuthException", code: failure } }));
        }
        if (failure) {
          res.writeHead(503, { "retry-after": "0" });
          return res.end(JSON.stringify({ error: { message: "Temporarily unavailable", code: 2 } }));
        }
        return res.end(JSON.stringify({ messaging_product: "whatsapp", contacts: [{ input: recipient, wa_id: recipient }], messages: [{ id: `wamid.OUT.${++n}` }] }));
      }
      if (req.method === "POST" && /^\/v[\d.]+\/[^/]+\/media$/.test(req.url ?? "")) {
        return res.end(JSON.stringify({ id: "MEDIA-E2E" }));
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { message: `mock: unhandled ${req.method} ${req.url}`, code: 100 } }));
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    return {
      requests, media, failures,
      url: `http://127.0.0.1:${server.address().port}`,
      /** Messages a person sees: text sent to a number, not read receipts or typing indicators. */
      replies: () => requests
        .filter((r) => r.method === "POST" && r.auth && r.json?.type === "text" && r.json.status !== "read")
        .map((r) => ({ to: r.json.to ?? r.json.recipient, text: r.json.text?.body ?? "" })),
      prompts: () => requests.filter(r => r.auth && r.json?.type === "interactive").map(r => r.json.interactive.body.text),
      files: () => requests.filter((r) => r.auth && r.json?.type === "document").map((r) => r.json),
      uploaded: () => requests.filter((r) => r.auth && r.path?.endsWith("/media")).map((r) => r.text),
      close: () => new Promise((done) => server.close(done)),
    };
  }
  function mediaBody(from, kind, media) {
    const payload = JSON.parse(body(from, ""));
    const message = payload.entry[0].changes[0].value.messages[0];
    delete message.text;
    message.type = kind;
    message[kind] = media;
    return JSON.stringify(payload);
  }
  return { body, mediaBody, headers, post, startMockGraph };
}
