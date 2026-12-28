import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { slackChannel } from "eve/channels/slack";

import { fetchSlack } from "./slack-webhook";
import { SLACK_FILE_LIMIT } from "./whatsapp-files";

const FILE = "https://files.slack.com/files-pri/T1-F1/report.html";

/** Read an attachment as Eve does, with only the network replaced. */
function attachment(t: TestContext, respond: (init: RequestInit) => Response, finalUrl?: string) {
  const requests: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    requests.push(init);
    const response = respond(init);
    if (finalUrl) Object.defineProperties(response, { url: { value: finalUrl }, redirected: { value: true } });
    return response;
  });
  const channel = slackChannel({
    api: { fetch: fetchSlack }, credentials: { botToken: "xoxb-test" }, uploadPolicy: { maxBytes: SLACK_FILE_LIMIT },
  }) as unknown as { adapter: { fetchFile(url: string): Promise<{ bytes: Buffer; mediaType?: string } | null> } };
  return { requests, read: () => channel.adapter.fetchFile(FILE) };
}

const html = () => new Response("<h1>Report</h1>", { headers: { "content-type": "text/html; charset=utf-8" } });

test("an HTML file attached in Slack is read, also after a redirect between Slack's file addresses", async (t) => {
  for (const finalUrl of [undefined, "https://demo.enterprise.slack.com/files/end"]) {
    const { read, requests } = attachment(t, html, finalUrl);
    const file = await read();
    assert.equal(Buffer.from(file!.bytes).toString(), "<h1>Report</h1>");
    assert.equal(file!.mediaType, "text/plain");
    assert.equal(new Headers(requests[0]!.headers).get("authorization"), "Bearer xoxb-test");
    t.mock.restoreAll();
  }
});

test("Slack's sign-in page is not taken for an attached file", async (t) => {
  const { read } = attachment(t, html, "https://demo.slack.com/?redir=%2Ffiles-pri%2FT1-F1%2Freport.html");
  await assert.rejects(read(), /sign-in page/);
});

test("a large attachment may take longer than Eve's 30 seconds, but not forever", async (t) => {
  const limits: number[] = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => { limits.push(ms); return timeout.call(AbortSignal, ms > 30_000 ? 200 : 10); });
  // Sends its last byte after Eve's shortened limit has passed. An aborted request fails like a real one.
  const { read } = attachment(t, ({ signal }) => new Response(new ReadableStream({
    async start(controller) {
      signal!.addEventListener("abort", () => controller.error(signal!.reason));
      controller.enqueue(new Uint8Array(4));
      await new Promise(done => setTimeout(done, 60));
      if (signal!.aborted) return;
      controller.enqueue(new Uint8Array(4));
      controller.close();
    },
  }), { headers: { "content-type": "video/mp4" } }));
  const file = await read();
  assert.equal(file!.bytes.length, 8);
  assert.equal(file!.mediaType, "video/mp4");
  assert.deepEqual(limits, [30_000, 120_000]);
});
