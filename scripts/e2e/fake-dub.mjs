import { createServer } from "node:http";

/** Receives the real Dub Node SDK's requests, redirected by fetch-redirect.mjs. */
export async function startFakeDub() {
  const leads = [];
  const key = "dub_test_local";
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/track/lead" || req.headers.authorization !== `Bearer ${key}`) {
      return res.writeHead(400).end();
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const lead = JSON.parse(Buffer.concat(chunks).toString());
      leads.push(lead);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        click: { id: lead.clickId }, link: null,
        customer: { externalId: lead.customerExternalId, name: null, email: null, avatar: null },
      }));
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    leads,
    env: { DUB_API_KEY: key, DUB_REFERRAL_DOMAIN: "go.example.test", WAKA_E2E_DUB_ORIGIN: `http://127.0.0.1:${server.address().port}` },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
