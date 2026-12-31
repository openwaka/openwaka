import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { crc32, inflateSync } from "node:zlib";
import { listZipEntries, readZipEntry } from "@waka/db";
import { buildTeamsAppPackage, buildTeamsManifestJson } from "./teams-manifest";
import { teamsPackageId } from "./teams-config";

const options = { appId: randomUUID(), appOrigin: "https://app.example.test/", docsOrigin: "https://docs.example.test" };

test("Teams manifest uses the app identity, supported scopes and public hostnames", t => {
  const clock = t.mock.method(Date, "now", () => Date.UTC(2027, 0, 15) - 1);
  const manifest = buildTeamsManifestJson(options);
  assert.equal(manifest.id, options.appId);
  assert.equal(manifest.manifestVersion, "1.25");
  assert.equal(manifest.version, "1.4.11");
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
  assert.notEqual(upgraded.version, manifest.version);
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

test("Teams ZIP contains the manifest and two decodable RGBA icons at the package root", () => {
  const bytes = buildTeamsAppPackage(options);
  const files = new Map(listZipEntries(bytes).map(entry => [entry.path, Buffer.from(readZipEntry(bytes, entry))]));
  assert.deepEqual([...files.keys()].sort(), ["color.png", "manifest.json", "outline.png"]);
  assert.deepEqual(JSON.parse(files.get("manifest.json")!.toString()), buildTeamsManifestJson(options));
  for (const [path, size] of [["color.png", 192], ["outline.png", 32]] as const) {
    const png = files.get(path)!;
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.toString("ascii", 12, 16), "IHDR");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert.equal(png[24], 8);
    assert.equal(png[25], 6);
    for (let pos = 8; pos < png.length;) {
      const end = pos + png.readUInt32BE(pos) + 8;
      assert.equal(crc32(png.subarray(pos + 4, end)), png.readUInt32BE(end));
      pos = end + 4;
    }
    const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    assert.equal(pixels.length, size * (1 + 4 * size));
    assert.equal(pixels[4], 0);
    assert.ok(pixels.includes(255));
    if (size === 32) {
      for (let i = 0; i < pixels.length; i += 129) {
        for (let j = i + 1; j < i + 129; j += 4) assert.equal(pixels.readUIntBE(j, 3), 0xffffff);
      }
    }
  }
});
