import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { TeamsAttachment, TeamsMessageActivity } from "eve/channels/teams";
import { TEAMS_FILES_MAX_BYTES } from "@waka/protocol/chat-upload-limits";
import { teamsPrivateContent } from "./teams-files";

const tenantId = randomUUID();
const document = {
  contentType: "application/vnd.microsoft.teams.file.download.info", name: "../stock.txt",
  content: { downloadUrl: "https://pilot.sharepoint.com/download?tempauth=fixture" },
};
const image = { contentType: "image/*", contentUrl: "https://smba.trafficmanager.net/emea/v3/attachments/picture/views/original" };
const credentials = { tokenProvider: () => "fixture" };
function message(attachments: TeamsAttachment[], scope: TeamsMessageActivity["scope"] = "personal", text = ""): TeamsMessageActivity {
  return {
    id: randomUUID(), type: "message", channelData: {}, raw: {}, from: { id: "user" }, recipient: { id: "bot" },
    serviceUrl: "https://smba.trafficmanager.net/emea/", isBotMentioned: false, mentions: [], scope, text, tenantId,
    conversation: { id: "chat", conversationType: scope, isGroup: scope !== "personal" }, attachments,
  };
}

test("private intake accepts file-only messages, ignores the HTML copy and never forwards file URLs", async t => {
  t.mock.property(process, "env", { NODE_ENV: "test" });
  t.mock.method(Date, "now", () => Date.UTC(2027, 0, 20));
  const calls: string[] = [];
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    calls.push(String(input));
    assert.equal(init.redirect, "error");
    const bearer = new Headers(init.headers).get("authorization");
    if (String(input) === image.contentUrl) {
      assert.equal(bearer, "Bearer fixture");
      return new Response(png);
    }
    assert.equal(bearer, null);
    return new Response("stock: 37");
  });
  const html = { contentType: "text/html", content: { content: '<img src="https://example.test/foo">' } };
  const parts = await teamsPrivateContent(message([document, image, html]), credentials);
  assert.deepEqual(parts, [
    { type: "file", filename: "stock.txt", mediaType: "text/plain", data: Buffer.from("stock: 37") },
    { type: "file", filename: "attachment-2.png", mediaType: "image/png", data: png },
  ]);
  for (const scope of ["groupChat", "channel", "unknown"] as const) {
    assert.equal(await teamsPrivateContent(message([document, image], scope, "hi"), credentials), "hi");
  }
  assert.deepEqual(calls, [document.content.downloadUrl, image.contentUrl]);
});

test("Teams rejects unsafe image origins and invalid tenant IDs without using a credential", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected request"); });
  const parts = await teamsPrivateContent(message([
    { ...image, contentUrl: "https://example.test/v3/attachments/picture/views/original" },
    { ...image, contentUrl: "https://smba.trafficmanager.net/v3/conversations/room" },
    { ...document, content: { ...document.content, tenantId: "invalid" } },
  ], "personal", "read these"), credentials);
  assert.equal(fetch.mock.callCount(), 0);
  assert.match(JSON.stringify(parts), /0 of 3/);
  assert.doesNotMatch(JSON.stringify(parts), /tempauth|example.test|fixture/);
});

test("Teams bounds the number of files and combined bytes even without Content-Length", async t => {
  t.mock.property(process, "env", { NODE_ENV: "test" });
  t.mock.method(Date, "now", () => Date.UTC(2027, 0, 20));
  let count = 0;
  const chunk = new Uint8Array(1024 * 1024);
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async () => {
    count++;
    if (count === 1) return new Response("x");
    if (count === 2) return new Response(new ReadableStream({
      pull(controller) { controller.enqueue(chunk); },
      cancel() { cancelled = true; },
    }));
    return new Response("wrong length", { headers: { "content-length": String(TEAMS_FILES_MAX_BYTES) } });
  });
  const parts = await teamsPrivateContent(message(Array(11).fill(document)), credentials);
  assert.equal(TEAMS_FILES_MAX_BYTES, 25 * 1024 * 1024);
  assert.ok(cancelled);
  assert.equal(count, 10);
  assert.match(JSON.stringify(parts), /1 of 11/);
  assert.doesNotMatch(JSON.stringify(parts), /tempauth/);
});

test("Teams normalizes pasted MIME labels and checks the actual format", async t => {
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(gif));
  const parts = await teamsPrivateContent(message([
    { ...image, contentType: " Image/GIF ; charset=binary " },
    { ...image, contentType: "IMAGE/*; name=pasted" },
    { ...image, contentType: "image/svg+xml" },
  ]), credentials);
  assert.equal(fetch.mock.callCount(), 2);
  assert.ok(Array.isArray(parts));
  assert.deepEqual(parts.slice(0, 2), [1, 2].map(index => ({
    type: "file", data: gif, mediaType: "image/gif", filename: `attachment-${index}.gif`,
  })));
  assert.match(JSON.stringify(parts.at(-1)), /2 of 3/);
  fetch.mock.mockImplementation(async () => new Response("<svg/>", { headers: { "content-type": "image/png" } }));
  const fake = await teamsPrivateContent(message([image]), credentials);
  assert.ok(Array.isArray(fake));
  assert.equal(fake.length, 1);
  assert.equal(fake[0].type, "text");
  assert.match(JSON.stringify(fake), /0 of 1/);
});
