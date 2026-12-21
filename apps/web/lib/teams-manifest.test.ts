import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { crc32, inflateSync } from "node:zlib";
import { listZipEntries, readZipEntry } from "@waka/db";
import { buildTeamsAppPackage, buildTeamsManifestJson } from "./teams-manifest";

const options = { appId: randomUUID(), appOrigin: "https://app.example.test/", docsOrigin: "https://docs.example.test" };

test("Teams manifest uses the app identity, supported scopes and public hostnames", t => {
  const clock = t.mock.method(Date, "now", () => Date.UTC(2027, 0, 15) - 1);
  const manifest = buildTeamsManifestJson(options);
  assert.equal(manifest.id, options.appId);
  assert.equal(manifest.manifestVersion, "1.25");
  assert.equal(manifest.supportsChannelFeatures, "tier1");
  assert.equal(manifest.webApplicationInfo.id, options.appId);
  assert.deepEqual(manifest.authorization.permissions.resourceSpecific, [
    { name: "ChannelMessage.Read.Group", type: "Application" },
    { name: "ChannelMember.Read.Group", type: "Application" },
    { name: "ChatMessage.Read.Chat", type: "Application" },
  ]);
  assert.match(manifest.description.full, /without a mention/);
  clock.mock.mockImplementation(() => Date.UTC(2027, 0, 15));
  const upgraded = buildTeamsManifestJson(options);
  assert.notEqual(upgraded.version, manifest.version);
  assert.deepEqual(upgraded.authorization.permissions.resourceSpecific, [
    ...manifest.authorization.permissions.resourceSpecific, { name: "File.ReadWriteSelected.User", type: "Application" },
  ]);
  assert.deepEqual(manifest.name, { short: "Waka", full: "Waka" });
  assert.deepEqual(manifest.bots, [{ botId: options.appId, scopes: ["personal", "team", "groupChat"], supportsFiles: true, isNotificationOnly: false }]);
  assert.deepEqual(manifest.permissions, ["identity", "messageTeamMembers"]);
  assert.deepEqual(manifest.validDomains, ["app.example.test", "docs.example.test"]);
  assert.equal(manifest.developer.privacyUrl, "https://app.example.test/privacy");
  const custom = buildTeamsManifestJson({ ...options, docsOrigin: options.appOrigin, botName: "Sales" });
  assert.deepEqual(custom.name, { short: "Sales", full: "Sales" });
  assert.deepEqual(custom.validDomains, ["app.example.test"]);
});

test("The compatibility package keeps channel support and the same identity across the file consent rollout", t => {
  const rollout = Date.UTC(2027, 0, 15);
  const clock = t.mock.method(Date, "now");
  for (const [date, version] of [[rollout - 1, "1.4.3"], [rollout, "1.5.3"]] as const) {
    clock.mock.mockImplementation(() => date);
    const scoped = buildTeamsManifestJson(options);
    const compat = buildTeamsManifestJson({ ...options, variant: "compat" });
    assert.equal(compat.version, version);
    assert.match(compat.description.full, /separately grant tenant-wide channel membership access/);
    assert.deepEqual(compat, {
      ...scoped,
      version,
      description: { ...scoped.description, full: compat.description.full },
      authorization: { permissions: { resourceSpecific: scoped.authorization.permissions.resourceSpecific
        .filter(permission => permission.name !== "ChannelMember.Read.Group") } },
    });
  }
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
