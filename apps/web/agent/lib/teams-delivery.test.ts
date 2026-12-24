import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { captureEvents } from "../../lib/event-log-fixture";
import { deliverTeamsFile, inlineTeamsImage, previewTeamsImage } from "./teams-delivery";
import { memberAuth } from "./whatsapp-auth";

after(async () => { await db.$client.end(); });

test("Teams inline images use the detected raster type, never an external URL", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const data = Buffer.from(png, "base64");
  const file = { filename: "photo.jpg", data };
  assert.deepEqual(inlineTeamsImage(file), { name: file.filename, contentType: "image/png", contentUrl: "data:image/png;base64," + png });
  assert.equal(inlineTeamsImage({ ...file, data: Buffer.from("<svg/>") }), undefined);
  assert.equal(inlineTeamsImage({ ...file, data: data.subarray(0, 9) }), undefined);
  assert.equal(inlineTeamsImage({ ...file, data: Buffer.concat([data, Buffer.alloc(1024 * 1024)]) }), undefined);
  data.writeUInt32BE(1024, 16);
  assert.ok(inlineTeamsImage(file));
  data.writeUInt32BE(1025, 20);
  assert.equal(inlineTeamsImage(file), undefined);
});

const noise = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp({ create: { width, height, channels, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 60 } } });
const decode = (url: string) => sharp(Buffer.from(url.slice(url.indexOf(",") + 1), "base64")).metadata();

test("a large image gets a smaller preview in a format Teams shows", async () => {
  const flat = sharp({ create: { width: 2880, height: 1800, channels: 4, background: "#fff" } });
  const cases = [
    { filename: "screen.shot.png", data: await flat.png().toBuffer(), name: "screen.shot.png", format: "png", size: [1024, 640] },
    // Too many bytes for a PNG preview, so a photo becomes a JPEG.
    { filename: "photo.png", data: await noise(2000, 1500).png().toBuffer(), name: "photo.jpg", format: "jpeg", size: [1024, 768] },
    { filename: "photo.jpeg", data: await noise(1000, 3000).jpeg().toBuffer(), name: "photo.jpg", format: "jpeg", size: [341, 1024] },
    { filename: "chart.webp", data: await flat.webp().toBuffer(), name: "chart.png", format: "png", size: [1024, 640] },
    { filename: "loop.gif", data: await flat.gif().toBuffer(), name: "loop.png", format: "png", size: [1024, 640] },
  ];
  for (const { filename, data, name, format, size } of cases) {
    const preview = await previewTeamsImage({ filename, data });
    assert.ok(preview?.contentUrl, filename);
    assert.equal(preview.name, name);
    assert.equal(preview.contentType, "image/" + format);
    const shown = await decode(preview.contentUrl);
    assert.deepEqual([shown.format, shown.width, shown.height], [format, ...size], filename);
    assert.ok(Buffer.from(preview.contentUrl.split(",")[1]!, "base64").length <= 1024 * 1024);
  }
});

test("a phone photo's preview stands upright", async () => {
  const data = await noise(3000, 2000).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const { width, height } = await decode((await previewTeamsImage({ filename: "p.jpg", data }))!.contentUrl!);
  assert.deepEqual([width, height], [683, 1024]);
});

test("documents, damaged images and oversized pictures get no preview", async () => {
  const data = await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#fff" } }).png().toBuffer();
  assert.equal(await previewTeamsImage({ filename: "a.svg", data: Buffer.from("<svg/>") }), undefined);
  assert.equal(await previewTeamsImage({ filename: "a.png", data: data.subarray(0, 60) }), undefined);
  data.writeUInt32BE(60_000, 16);
  data.writeUInt32BE(60_000, 20);
  assert.equal(await previewTeamsImage({ filename: "bomb.png", data }), undefined);
});

test("the original is still offered when Teams rejects the preview", async t => {
  const dir = mkdtempSync(join(tmpdir(), "waka-preview-"));
  const orgId = randomUUID(), userId = randomUUID(), tenant = randomUUID(), connectionId = randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/", email = userId + "@example.test";
  const sender = { id: "29:sender", aadObjectId: randomUUID(), tenantId: tenant, userRole: "user", name: "Sam", email, userPrincipalName: email };
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID(), WAKA_LOCAL_BLOB_DIR: dir,
    TEAMS_FILE_CERTIFICATE: "unused", TEAMS_FILE_PRIVATE_KEY: "unused" });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Sam", email, emailVerified: true });
  await db.insert(tables.member).values({ id: userId, userId, organizationId: orgId, role: "member" });
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl });
  t.after(async () => {
    rmSync(dir, { recursive: true, force: true });
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  let rejectPreview = false;
  let sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.endsWith("/oauth2/v2.0/token")) return Response.json({ access_token: "token", token_type: "Bearer", expires_in: 3600 });
    if (init?.method !== "POST") return Response.json(sender);
    const { contentType } = JSON.parse(String(init.body)).attachments[0];
    sent.push(contentType);
    return rejectPreview && contentType.startsWith("image/") ? Response.json({}, { status: 400 }) : Response.json({ id: "sent" });
  });
  const auth = { current: memberAuth("waka-teams", { orgId, userId, memberId: userId }, {
    teamsConnectionId: connectionId, teamsTenantId: tenant, teamsUserId: sender.id, teamsAadObjectId: sender.aadObjectId,
    teamsConversationType: "personal", teamsConversationId: "dm", teamsReplyToId: "", teamsServiceUrl: serviceUrl,
  }) };
  const data = await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#fff" } }).png().toBuffer();
  const deliver = () => deliverTeamsFile(auth, { filename: "wide.png", data }, new AbortController().signal);
  const consent = "application/vnd.microsoft.teams.card.file.consent";
  assert.match(await deliver(), /^Posted a smaller preview of the image and a consent request/);
  assert.deepEqual(sent, ["image/png", consent]);
  sent = [];
  rejectPreview = true;
  assert.match(await deliver(), /^Sent a consent request\./);
  assert.deepEqual(sent, ["image/png", consent]);

  // Without the file certificate only the preview arrives, and the log says why.
  sent = [];
  rejectPreview = false;
  process.env.TEAMS_FILE_CERTIFICATE = "";
  const events = captureEvents(t);
  assert.match(await deliver(), /^Posted a smaller preview of the image\. The original was not confirmed/);
  assert.deepEqual(sent, ["image/png"]);
  assert.deepEqual(events.map(event => event.attributes?.reason), ["file_credential_missing", "file_original_unconfirmed"]);
});
