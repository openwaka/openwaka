import assert from "node:assert/strict";
import { test } from "node:test";
import { isSkillName, readSkillReads, recordSkillRead } from "@waka/db";
import { MemoryBlobStore } from "@waka/db/testing";

import { changePlugin, packageKey } from "../../lib/api/plugin-store";
import { pluginAssets } from "./plugin-skills";
import { installSample } from "./plugin-skills-fixture";
import { applySkillCommand, availableSkillNames, slackSkillNames } from "./skill-command";
import { teamSkillPackages } from "./team-skills";

test("enabled plugin skills use the same team boundary and commands, with distinct names and files", async t => {
  const blobs = new MemoryBlobStore();
  const objects = blobs.objects();
  const org = "warehouse";
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_PLUGIN_PREVIEW: "off" });
  const shop = await installSample(objects, org, "shop.co");
  await installSample(objects, org, "store");
  await objects.put(org + "/team/skills/count/SKILL.md", Buffer.from("---\nname: count\ndescription: Local count\n---\nIn house."));
  const read = () => teamSkillPackages(blobs, org);
  const names = (id: string) => availableSkillNames(id, blobs);
  const action = "shop_co--count";
  assert.equal(isSkillName(action), false, "ordinary team folders never take a plugin name");
  assert.deepEqual((await read()).map(s => s.name), ["count"]);
  assert.ok(!(await names(org)).includes(action));
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "1";
  const skills = await read();
  assert.deepEqual(skills.map(s => s.name).sort(), ["count", action, "shop_co--ship", "store--count", "store--ship"]);
  const chosen = skills.find(s => s.name === action)!;
  assert.match(chosen.content, /shop.co uses common\/references\/items.md/);
  const ship = skills.find(s => s.name === "shop_co--ship")!;
  assert.equal(ship.content, "Check the address in [items](common/references/items.md) or common/references/items.md, not ../common/references/missing.md.");
  assert.deepEqual(Object.keys(ship.files), ["common/references/items.md"]);
  assert.equal(new TextDecoder().decode(ship.files["common/references/items.md"]), "units");
  assert.match(chosen.content, /This skill requires: list_orders/);
  assert.deepEqual(Object.keys(chosen.files).sort(), ["assets/detail.txt", "common/references/items.md"]);
  assert.equal(new TextDecoder().decode(chosen.files["common/references/items.md"]), "units");
  assert.equal(new TextDecoder().decode(chosen.files["assets/detail.txt"]), "shop.co");
  assert.match(skills.find(s => s.name === "store--count")!.content, /store uses/);
  assert.deepEqual(await teamSkillPackages(blobs, "different"), []);
  const room = { teamAllowed: true, audience: "external" };
  assert.ok(!(await slackSkillNames(org, room, true, blobs)).includes(action));
  assert.ok((await slackSkillNames(org, room, false, blobs)).includes(action));
  assert.ok(!(await availableSkillNames(org, blobs, false)).includes(action));
  const slack = "<slack_message>\n<bot>\nid: U123\n</bot>\n<content>\n<@U123> /shop_co--count today\n</content>\n</slack_message>";
  assert.match(String(await applySkillCommand(slack, org, "slack", names)), /First load the "shop_co--count" skill/);
  assert.match(String(await applySkillCommand("/" + action, org, "web", names)), /First load the "shop_co--count" skill/);
  await recordSkillRead(objects, org, action, new Date());
  assert.equal((await readSkillReads(objects, org, action)).count, 1);
  assert.equal((await readSkillReads(objects, org, "store--count")).count, 0);
  for (const enabled of [false, true, null]) {
    assert.ok((await changePlugin(objects, org, shop.id, enabled)).ok);
    assert.equal((await names(org)).includes(action), !!enabled);
    assert.equal((await read()).some(s => s.name === action), !!enabled);
    assert.ok((await names(org)).includes("store--count"));
  }
});

test("long plugin names keep the separator and distinguish the truncated portion", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_PLUGIN_PREVIEW: "1" });
  const blobs = new MemoryBlobStore();
  for (const end of ["a", "b"]) await installSample(blobs.objects(), "org", "s".repeat(63) + end);
  const names = (await teamSkillPackages(blobs, "org")).map(s => s.name);
  assert.equal(new Set(names).size, 4);
  for (const name of names) {
    assert.ok(name.length <= 64);
    assert.match(name, /^s+--(count|ship)-[a-f0-9]+$/);
    assert.match(String(await applySkillCommand("/" + name, "org", "web", async () => names)), /First load/);
  }
});

test("plugin skill guidance follows the account scope and a lost archive leaves other skills usable", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_PLUGIN_PREVIEW: "1" });
  const blobs = new MemoryBlobStore(), objects = blobs.objects();
  const pack = await installSample(objects, "org", "orders", "metadata:\n  waka-connectors: gmail\n");
  await installSample(objects, "org", "shipping");
  const read = (external: boolean) => teamSkillPackages(blobs, "org", null, undefined, true, external);
  const first = (await read(false)).find(s => s.name === "orders--count")!;
  assert.match(first.content, /needs gmail.*link to add it/);
  const external = (await read(true)).find(s => s.name === "orders--count")!;
  assert.match(external.content, /needs gmail.*not enabled for external Slack channels/);
  await objects.delete(packageKey("org", pack));
  assert.deepEqual((await read(false)).map(s => s.name), ["shipping--count", "shipping--ship"]);
});

test("only mounted sibling references are rebased in the skill instructions", () => {
  const path = "shared/references/guide.md";
  const entries = new Map([["skills/" + path, new Uint8Array()]]);
  const other = ["../../" + path, "../" + path + ".bak", "https://example.test/../" + path].join(" ");
  const result = pluginAssets(entries, "skills/orders/SKILL.md", other + " See ../" + path + ".");
  assert.equal(result.body, other + " See " + path + ".");
});
