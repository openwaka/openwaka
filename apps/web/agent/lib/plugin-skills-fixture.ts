import { type ObjectStore } from "@waka/db";
import { zipFixture } from "@waka/db/testing";
import assert from "node:assert/strict";

import { selectPlugin } from "../../lib/api/plugin-preview";
import { installPlugin } from "../../lib/api/plugin-store";
import { zipUploadFiles } from "../../lib/api/skill-upload";

export async function installSample(objects: ObjectStore, orgId: string, name: string, metadata = "") {
  const selected = await selectPlugin(zipUploadFiles(zipFixture([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name }) },
    { path: "skills/stats/SKILL.md", data: `---\nname: count\ndescription: Count orders.\n${metadata}allowed-tools: [list_orders]\n---\n${name} uses common/references/items.md` },
    { path: "skills/stats/assets/detail.txt", data: name },
    { path: "skills/stats/.hidden", data: "ignored" },
    { path: "skills/common/references/items.md", data: "units" },
    { path: "skills/common/references/other.md", data: "unreferenced" },
    { path: "skills/ship/SKILL.md", data: "---\nname: ship\ndescription: Ship orders.\n---\nCheck the address in [items](../common/references/items.md) or ../common/references/items.md, not ../common/references/missing.md." },
    { path: "skills/broken/SKILL.md", data: "no frontmatter" },
  ])), "");
  assert.ok(selected);
  const saved = await installPlugin(objects, orgId, selected, {}, "b".repeat(64));
  assert.ok(saved.ok);
  return saved.plugin;
}
