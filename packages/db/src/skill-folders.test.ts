import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, it } from "node:test";

import { MemoryBlobStore } from "@waka/db/testing";
import { ObjectFileSystem } from "./fs/object-fs.ts";
import type { FileScope } from "./fs/scope.ts";
import { SKILL_DISABLED_FILE, clearSkillCache, listSkillFolders, type SkillFs } from "./skill-folders.ts";

const enc = (text: string) => new TextEncoder().encode(text);
const skillMd = (name: string, body = "Do it.", extra = "", description = "Sum sales. Use when asked for a report.") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`;

function team() {
  const blobs = new MemoryBlobStore();
  const scope: FileScope = { kind: "org", organizationId: `org_${randomUUID()}` };
  const fs = new ObjectFileSystem({ scope, blobs });
  return { fs };
}

/** The filesystem as listing sees it, recording what it does. */
function recording(fs: SkillFs) {
  const calls: string[] = [];
  const wrapped: SkillFs = {
    listFilesUnder: (prefix) => (calls.push(`list ${prefix}`), fs.listFilesUnder(prefix)),
    readFileBuffer: (path) => (calls.push(`read ${path}`), fs.readFileBuffer(path)),
  };
  return { fs: wrapped, calls };
}

beforeEach(() => clearSkillCache());

describe("listSkillFolders", () => {
  it("keeps only declared app dependencies when reading a cached skill", async () => {
    const { fs } = team();
    await fs.mkdir("skills/orders", { recursive: true });
    await fs.writeFile("skills/orders/SKILL.md", skillMd("orders", "Use Gmail.", "metadata:\n  waka-connectors: shopify shopify\n"));
    for (let run = 0; run < 2; run++) {
      const [entry] = await listSkillFolders(fs);
      assert.ok(entry?.valid);
      assert.deepEqual(entry.connectors, ["shopify"]);
    }
    await fs.writeFile("skills/orders/SKILL.md", skillMd("orders", "Use Gmail."));
    const [updated] = await listSkillFolders(fs);
    assert.ok(updated?.valid);
    assert.deepEqual(updated.connectors ?? [], []);
  });

  it("lists skills with their files and says why a folder is not one", async () => {
    const { fs } = team();
    await fs.mkdir("skills/daily-sum/scripts", { recursive: true });
    await fs.writeFile("skills/daily-sum/SKILL.md", skillMd("daily-sum", "Run scripts/sum.", "allowed-tools: Bash(git:*) read\n"));
    await fs.writeFile("skills/daily-sum/scripts/sum", "#!/bin/bash\n");
    await fs.mkdir("skills/plain", { recursive: true });
    await fs.writeFile("skills/plain/SKILL.md", skillMd("plain"));
    await fs.mkdir("skills/no-skill-md", { recursive: true });
    await fs.writeFile("skills/no-skill-md/notes.md", "n");
    await fs.mkdir("skills/bad-front", { recursive: true });
    await fs.writeFile("skills/bad-front/SKILL.md", "# no frontmatter\n");
    await fs.mkdir("skills/renamed", { recursive: true });
    await fs.writeFile("skills/renamed/SKILL.md", skillMd("other-name"));
    await fs.mkdir("skills/My Skill", { recursive: true });
    await fs.writeFile("skills/My Skill/SKILL.md", skillMd("my-skill"));
    await fs.mkdir("skills/huge", { recursive: true });
    await fs.writeFile("skills/huge/SKILL.md", skillMd("huge", "y".repeat(64 * 1024)));
    // A built-in name is reserved: the folder is listed as not a skill. A file or an empty folder under skills/ is not listed at all.
    await fs.mkdir("skills/aisa", { recursive: true });
    await fs.writeFile("skills/aisa/SKILL.md", skillMd("aisa"));
    await fs.writeFile("skills/loose.md", "x");
    await fs.mkdir("skills/empty-dir", { recursive: true });

    const { fs: seen, calls } = recording(fs);
    const listed = await listSkillFolders(seen);
    assert.deepEqual(calls.filter((call) => call.startsWith("list ")), ["list skills/"]);
    assert.deepEqual(listed.map((item) => item.name), ["My Skill", "aisa", "bad-front", "daily-sum", "huge", "no-skill-md", "plain", "renamed"]);
    const byName = Object.fromEntries(listed.map((item) => [item.name, item]));

    const daily = byName["daily-sum"]!;
    assert.ok(daily.valid);
    if (daily.valid) {
      assert.equal(daily.description, "Sum sales. Use when asked for a report.");
      assert.deepEqual(daily.allowedTools, ["Bash", "read"]);
      assert.equal(daily.hasScripts, true);
      assert.deepEqual(daily.files, [{ path: "SKILL.md", size: enc(skillMd("daily-sum", "Run scripts/sum.", "allowed-tools: Bash(git:*) read\n")).byteLength }, { path: "scripts/sum", size: 12 }]);
      assert.ok(daily.updatedAt instanceof Date && daily.updatedAt.getTime() > 0);
    }
    const plain = byName["plain"]!;
    assert.ok(plain.valid && !plain.hasScripts && plain.allowedTools.length === 0);

    const reason = (name: string) => (byName[name]!.valid ? "" : (byName[name] as { reason: string }).reason);
    assert.match(reason("no-skill-md"), /SKILL\.md is missing/);
    assert.match(reason("bad-front"), /must start with YAML frontmatter/);
    assert.match(reason("renamed"), /name "other-name" must match the folder name "renamed"/);
    assert.match(reason("My Skill"), /not a valid skill name/);
    assert.match(reason("huge"), /longer than 64KB/);
    // Even with a valid SKILL.md: the built-in skill of that name is the one the model gets.
    assert.match(reason("aisa"), /the name "aisa" is reserved for a built-in skill/);
  });

  it("keeps the disabled marker out of the files and modification time", async () => {
    const { fs } = team();
    await fs.mkdir("skills/report", { recursive: true });
    await fs.writeFile("skills/report/SKILL.md", skillMd("report"));
    await fs.writeFile(`skills/report/${SKILL_DISABLED_FILE}`, "any content");
    const markerTime = new Date("2035-01-01T00:00:00Z");
    const listing: SkillFs = {
      listFilesUnder: async (prefix) => (await fs.listFilesUnder(prefix)).map((file) =>
        file.path.endsWith(SKILL_DISABLED_FILE) ? { ...file, mtime: markerTime } : file),
      readFileBuffer: (path) => fs.readFileBuffer(path),
    };
    const [disabled] = await listSkillFolders(listing);
    assert.ok(disabled?.valid);
    assert.equal(disabled.enabled, false);
    assert.deepEqual(disabled.files.map((file) => file.path), ["SKILL.md"]);

    await fs.rm(`skills/report/${SKILL_DISABLED_FILE}`);
    const [enabled] = await listSkillFolders(listing);
    assert.ok(enabled?.valid);
    assert.deepEqual(enabled, { ...disabled, enabled: true });
  });

  it("reads a SKILL.md again only after it changed", async () => {
    const { fs } = team();
    await fs.mkdir("skills/one", { recursive: true });
    await fs.mkdir("skills/two", { recursive: true });
    await fs.mkdir("skills/broken", { recursive: true });
    await fs.mkdir("skills/gap", { recursive: true });
    await fs.writeFile("skills/one/SKILL.md", skillMd("one", "a", "", "First version."));
    await fs.writeFile("skills/two/SKILL.md", skillMd("two"));
    await fs.writeFile("skills/broken/SKILL.md", "nothing");
    await fs.writeFile("skills/gap/notes.md", "no skill file");
    const { fs: seen, calls } = recording(fs);
    const reads = () => calls.filter((call) => call.startsWith("read ")).length;

    await listSkillFolders(seen);
    assert.equal(reads(), 3, "one read per SKILL.md; a folder without one is not read");
    await listSkillFolders(seen);
    await listSkillFolders(seen);
    assert.equal(reads(), 3, "unchanged files are not read again, a broken one included");

    // The same size and the same second, different bytes: the etag still tells.
    await fs.writeFile("skills/one/SKILL.md", skillMd("one", "b", "", "Second version."));
    const after = await listSkillFolders(seen);
    assert.equal(reads(), 4);
    const one = after.find((item) => item.name === "one")!;
    assert.ok(one.valid && one.description === "Second version.");
    await listSkillFolders(seen);
    assert.equal(reads(), 4);

    // A broken file that is fixed is read and listed as a skill.
    await fs.writeFile("skills/broken/SKILL.md", skillMd("broken"));
    const fixed = (await listSkillFolders(seen)).find((item) => item.name === "broken")!;
    assert.equal(reads(), 5);
    assert.equal(fixed.valid, true);
  });

  it("parses the same bytes under another folder name by their own name, and keeps teams apart", async () => {
    const first = team();
    const second = team();
    for (const { fs } of [first, second]) await fs.mkdir("skills/a", { recursive: true });
    await first.fs.writeFile("skills/a/SKILL.md", skillMd("a", "x", "", "Team one's skill."));
    await second.fs.writeFile("skills/a/SKILL.md", skillMd("a", "x", "", "Team two's skill."));
    const [one] = await listSkillFolders(first.fs);
    const [two] = await listSkillFolders(second.fs);
    assert.ok(one!.valid && one!.description === "Team one's skill.");
    assert.ok(two!.valid && two!.description === "Team two's skill.");
    // Identical bytes in a folder of another name are not the same skill: the name is checked against the folder.
    await first.fs.mkdir("skills/b", { recursive: true });
    await first.fs.writeFile("skills/b/SKILL.md", skillMd("a", "x", "", "Team one's skill."));
    const both = await listSkillFolders(first.fs);
    assert.equal(both.find((item) => item.name === "b")!.valid, false);
  });
});
