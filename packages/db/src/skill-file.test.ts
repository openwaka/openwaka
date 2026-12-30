import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isSkillName, renderSkillFile, splitAllowedTools, validateSkillFile } from "./skill-file.ts";

describe("SKILL.md format (Agent Skills spec)", () => {
  const md = (front: string, body = "Do it.") => `---\n${front}\n---\n${body}\n`;

  it("keeps each tool declaration together when an array has spaces inside arguments", () => {
    const header = "name: daily-report\ndescription: Summarize the day.\nallowed-tools: ";
    const tools = ["Read", "Bash(curl *)", 'Bash("${CLAUDE_PLUGIN_ROOT}/scripts/api-request.sh" *)', "AskUserQuestion", "Read"];
    const checked = validateSkillFile(md(header + JSON.stringify(tools)), "daily-report");
    assert.ok(checked.ok);
    assert.deepEqual(checked.allowedTools, ["Read", "Bash", "AskUserQuestion"]);
    for (const bad of [[1], ["Read", null], ["Read", {}], false]) {
      const invalid = validateSkillFile(md(header + JSON.stringify(bad)), "daily-report");
      assert.ok(!invalid.ok && invalid.reason.includes("array of strings"));
    }
  });

  it("accepts the required and optional fields and returns the body", () => {
    const checked = validateSkillFile(
      md(
        'name: daily-report\ndescription: "每天汇总: 销量、库存。用户说「日报」时用。"\nlicense: MIT\ncompatibility: needs python3\nmetadata:\n  author: me\nallowed-tools: bash read',
        "# 做法\n1. 读数据",
      ),
      "daily-report",
    );
    assert.deepEqual(checked, {
      ok: true,
      name: "daily-report",
      description: "每天汇总: 销量、库存。用户说「日报」时用。",
      body: "# 做法\n1. 读数据",
      allowedTools: ["bash", "read"],
      metadata: { author: "me" },
      ignoredFields: [],
      connectors: [],
    });
    assert.deepEqual(splitAllowedTools("Bash(git:*)  read bash read"), ["Bash", "read", "bash"]);
    const folded = validateSkillFile("---\r\nname: x\r\ndescription: >\r\n  line one\r\n  line two\r\n---\r\nbody", "x");
    assert.equal(folded.ok && folded.description, "line one line two");
  });

  it("rejects what the spec rejects, with a reason", () => {
    const cases: Array<[string, string, RegExp]> = [
      ["# no frontmatter", "x", /must start with YAML frontmatter/],
      [md("name: [x"), "x", /not valid YAML/],
      [md("description: d"), "x", /needs a name/],
      [md("name: 日报\ndescription: d"), "日报", /lowercase/],
      [md("name: Daily\ndescription: d"), "Daily", /lowercase/],
      [md("name: -x\ndescription: d"), "-x", /lowercase/],
      [md("name: a--b\ndescription: d"), "a--b", /lowercase/],
      [md(`name: ${"a".repeat(65)}\ndescription: d`), "a".repeat(65), /lowercase/],
      [md("name: x\ndescription: d"), "y", /must match the folder name "y"/],
      [md("name: x"), "x", /needs a description/],
      [md(`name: x\ndescription: ${"长".repeat(1025)}`), "x", /longer than 1024/],
    ];
    for (const [text, folder, reason] of cases) {
      const checked = validateSkillFile(text, folder);
      assert.equal(checked.ok, false, text);
      assert.match(checked.ok ? "" : checked.reason, reason, text);
    }
  });

  it("retains external declarations while interpreting only supported fields", () => {
    const result = validateSkillFile(md("name: x\ndescription: d\nversion: 2\nmetadata:\n  n: 1\n  waka-connectors: gmail shopify gmail"), "x");
    assert.ok(result.ok);
    assert.deepEqual(result.ignoredFields, ["version", "metadata.n"]);
    assert.deepEqual(result.connectors, ["gmail", "shopify"]);
    assert.deepEqual(result.metadata, { "waka-connectors": "gmail shopify gmail" });
  });

  it("renders a file that validates, quoting when YAML needs it", () => {
    for (const description of ["每天汇总销量", "a: b", "- starts with dash", "quote \" inside", "多行\n说明", "#hash"]) {
      const text = renderSkillFile({ name: "daily-report", description, body: "做法" });
      const checked = validateSkillFile(text, "daily-report");
      assert.ok(checked.ok, text);
      assert.equal(checked.description, description.replace(/\s+/g, " "));
      assert.equal(checked.body, "做法");
    }
    assert.equal(
      renderSkillFile({ name: "daily-report", description: "每天汇总", body: "" }),
      "---\nname: daily-report\ndescription: 每天汇总\n---\n\n",
    );
  });

  it("checks skill names", () => {
    for (const good of ["a", "daily-report", "v2-sales", "a".repeat(64)]) assert.equal(isSkillName(good), true, good);
    for (const bad of ["", "-x", "x-", "a--b", "A", "日报", "a_b", "a b", "a".repeat(65)]) assert.equal(isSkillName(bad), false, bad);
  });
});
