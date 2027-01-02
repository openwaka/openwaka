import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { listZipEntries, readZipEntry } from "@waka/db";
import sharp from "sharp";
import { buildTeamsAppPackage, buildTeamsManifestJson } from "./teams-manifest";
import { teamsPackageId } from "./teams-config";

const options = { appId: randomUUID(), appOrigin: "https://app.example.test/", docsOrigin: "https://docs.example.test" };

test("Teams manifest uses the app identity, supported scopes and public hostnames", t => {
  const clock = t.mock.method(Date, "now", () => Date.UTC(2027, 0, 15) - 1);
  const manifest = buildTeamsManifestJson(options);
  assert.equal(manifest.id, options.appId);
  assert.equal(manifest.manifestVersion, "1.25");
  assert.equal(manifest.version, "1.4.12");
  assert.equal(manifest.developer.name, "Setall");
  assert.equal(manifest.supportsChannelFeatures, "tier1");
  assert.equal(manifest.webApplicationInfo.id, options.appId);
  assert.deepEqual(manifest.authorization.permissions.resourceSpecific, [
    { name: "ChannelMessage.Read.Group", type: "Application" },
    { name: "ChannelMember.Read.Group", type: "Application" },
    { name: "ChatMessage.Read.Chat", type: "Application" },
  ]);
  assert.match(manifest.description.full, /without a mention/);
  assert.match(manifest.description.short, /AI coworker/);
  assert.match(manifest.description.full, /Setall is a paid service/);
  // Limits set by the manifest schema and the Teams Store.
  assert.ok(manifest.description.short.length <= 80 && manifest.description.full.length <= 4000 && manifest.description.full.split(/\s+/).length <= 500);
  for (const need of ["(https://app.example.test/login)", "(https://app.example.test/setup?app=teams)", "(https://app.example.test/support)", "Teams Administrator or Global Administrator", "Guests can't use it"]) {
    assert.ok(manifest.description.full.includes(need), need);
  }
  assert.match(manifest.description.full, /Check important information.*report an inappropriate reply.*@/);
  clock.mock.mockImplementation(() => Date.UTC(2027, 0, 15));
  const upgraded = buildTeamsManifestJson(options);
  assert.equal(upgraded.version, "1.5.1");
  assert.deepEqual(upgraded.authorization.permissions.resourceSpecific, [
    ...manifest.authorization.permissions.resourceSpecific, { name: "File.ReadWriteSelected.User", type: "Application" },
  ]);
  assert.deepEqual(manifest.name, { short: "Setall", full: "Setall" });
  assert.deepEqual(manifest.bots, [{ botId: options.appId, scopes: ["personal", "team", "groupChat"], supportsFiles: true, isNotificationOnly: false }]);
  assert.deepEqual(manifest.permissions, ["identity", "messageTeamMembers"]);
  assert.deepEqual(manifest.validDomains, ["app.example.test", "docs.example.test"]);
  assert.equal(manifest.developer.privacyUrl, "https://app.example.test/privacy");
  const custom = buildTeamsManifestJson({ ...options, docsOrigin: options.appOrigin, botName: "Sales" });
  assert.deepEqual(custom.name, { short: "Sales", full: "Sales" });
  assert.deepEqual(custom.validDomains, ["app.example.test"]);
});

test("a package ID replaces only the app's ID in Teams catalogs", () => {
  const packageId = randomUUID();
  assert.equal(teamsPackageId({ TEAMS_PACKAGE_ID: ` ${packageId.toUpperCase()} ` } as unknown as NodeJS.ProcessEnv), packageId);
  assert.equal(teamsPackageId({} as NodeJS.ProcessEnv), null);
  assert.equal(teamsPackageId({ TEAMS_PACKAGE_ID: "waka" } as unknown as NodeJS.ProcessEnv), null);
  assert.deepEqual(buildTeamsManifestJson({ ...options, packageId }), { ...buildTeamsManifestJson(options), id: packageId });
  assert.equal(buildTeamsManifestJson({ ...options, packageId: null }).id, options.appId);
});

test("Teams ZIP contains the manifest, an opaque color icon and a white outline icon at the package root", async () => {
  const bytes = buildTeamsAppPackage(options);
  const files = new Map(listZipEntries(bytes).map(entry => [entry.path, Buffer.from(readZipEntry(bytes, entry))]));
  assert.deepEqual([...files.keys()].sort(), ["color.png", "manifest.json", "outline.png"]);
  assert.deepEqual(JSON.parse(files.get("manifest.json")!.toString()), buildTeamsManifestJson(options));
  const pixels = async (path: string, size: number) => {
    const { format, width, height } = await sharp(files.get(path)!).metadata();
    assert.deepEqual({ format, width, height }, { format: "png", width: size, height: size });
    const data = await sharp(files.get(path)!).ensureAlpha().raw().toBuffer();
    return Array.from({ length: size * size }, (_, i) => data.readUInt32BE(i * 4));
  };
  const color = await pixels("color.png", 192);
  assert.equal(color[0], 0x22c777ff);
  assert.ok(color.every(pixel => (pixel & 0xff) === 0xff));
  const outline = await pixels("outline.png", 32);
  // Teams rejects any color but white. Its corners are empty, and the drawing reaches full white.
  assert.ok(outline.every(pixel => pixel >>> 8 === 0xffffff));
  assert.ok(outline[0] === 0xffffff00 && outline.includes(0xffffffff));
});
