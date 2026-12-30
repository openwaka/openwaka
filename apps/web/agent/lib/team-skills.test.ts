import assert from "node:assert/strict";
import { test } from "node:test";

import { ObjectFileSystem, SKILL_DISABLED_FILE } from "@waka/db";
import { MemoryBlobStore } from "@waka/db/testing";

import { sessionIdentity } from "./identity";
import { connectorGuidance, teamSkillPackages } from "./team-skills";

test("session identity accepts team runs without a personal member", () => {
  assert.deepEqual(sessionIdentity({ current: { attributes: { orgId: "org", userId: null, memberId: null } } }),
    { orgId: "org", userId: null, memberId: null });
  assert.throws(() => sessionIdentity(undefined), /session has no organization/);
});

test("the next turn sees skills edited through the console or the S3 mount", async () => {
  const blobs = new MemoryBlobStore();
  const fs = new ObjectFileSystem({ blobs, scope: { kind: "org", organizationId: "org1" } });
  const skillDir = "/skills/report";
  const asset = new Uint8Array([0, 255, 128]);
  const skill = (version: string) => "---\nname: report\ndescription: " + version + " report\n---\n" + version + "\n";

  await fs.mkdir(skillDir + "/assets", { recursive: true });
  await fs.writeFile(skillDir + "/SKILL.md", skill("First"));
  await fs.writeFile(skillDir + "/assets/data.bin", asset);
  const [first] = await teamSkillPackages(blobs, "org1");
  assert.equal(first?.description, "First report");
  assert.equal(first?.content.trim(), "First");
  assert.deepEqual(Buffer.from(first!.files["assets/data.bin"]!), Buffer.from(asset));
  assert.equal(first?.files["SKILL.md"], undefined);

  const mount = blobs.objects();
  await mount.put("org1/team/skills/report/SKILL.md", Buffer.from(skill("Updated")));
  await mount.delete("org1/team/skills/report/assets/data.bin");
  const [updated] = await teamSkillPackages(blobs, "org1");
  assert.equal(updated?.description, "Updated report");
  assert.equal(updated?.content.trim(), "Updated");
  assert.deepEqual(updated?.files, {});
  const marker = `org1/team/skills/report/${SKILL_DISABLED_FILE}`;
  await mount.put(marker, new Uint8Array());
  assert.deepEqual(await teamSkillPackages(blobs, "org1"), []);
  await mount.delete(marker);
  assert.deepEqual(await teamSkillPackages(blobs, "org1"), [updated]);
  assert.deepEqual(await teamSkillPackages(blobs, "org2"), []);
});

test("active connections satisfy a dependency even when another account is expired", () => {
  assert.equal(connectorGuidance(["gmail"], [{ provider: "gmail", status: "expired" }, { provider: "gmail", status: "active" }]), "");
  assert.match(connectorGuidance(["gmail"], []), /link to add it/);
  assert.match(connectorGuidance(["gmail"], [{ provider: "gmail", status: "expired" }]), /link to reconnect it/);
  assert.match(connectorGuidance(["gmail"], [{ provider: "gmail", status: "reconnecting" }]), /Finish reconnecting/);
  assert.match(connectorGuidance(["meta_ads", "google_ads"], []), /integration_search \(source "ads"\)/);
  assert.match(connectorGuidance(["meta_ads"], [], true), /not available in external Slack channels/);
});

test("twenty steps reuse the turn index and a large asset without further storage requests", async (t) => {
  const blobs = new MemoryBlobStore();
  const objects = blobs.objects();
  const root = "multi-step-org/team/skills/report/";
  await objects.put(root + "SKILL.md", Buffer.from("---\nname: report\ndescription: count reads\n---\nUse the asset."));
  await objects.put(root + "data.bin", Buffer.alloc(1100 * 1024, 42));
  const list = t.mock.method(objects, "list");
  const get = t.mock.method(objects, "get");
  const conditional = t.mock.method(objects, "getUnlessMatch");
  const head = t.mock.method(objects, "head");
  type Memoize = NonNullable<Parameters<typeof teamSkillPackages>[3]>;
  let cached: ReturnType<Memoize> | undefined;
  const memo: Memoize = (read) => cached ??= read();
  const resolve = () => teamSkillPackages(blobs, "multi-step-org", null, memo);
  const counts = () => [list, get, conditional, head].map((call) => call.mock.callCount());

  const [first] = await resolve();
  assert.equal(first?.files["data.bin"]?.length, 1100 * 1024);
  assert.ok(JSON.stringify(await cached).length < 1024);
  const initial = counts();
  assert.ok(list.mock.callCount() > 0);
  for (let step = 1; step < 20; step++) {
    const [skill] = await resolve();
    assert.equal(skill?.files["data.bin"]?.[0], 42);
  }
  assert.deepEqual(counts(), initial);

  await objects.put(root + "data.bin", Buffer.from([24]));
  const [nextTurn] = await teamSkillPackages(blobs, "multi-step-org");
  assert.equal(nextTurn?.files["data.bin"]?.[0], 24);
  // The worker now holds the new version. A previous turn must not mix it with its old manifest.
  assert.deepEqual(await resolve(), []);
});
