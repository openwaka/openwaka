import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { compileManual } from "../../scripts/build-product-manual.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const agent = join(root, "apps", "web", "agent");

const sources = async (directory: string) =>
  (await readdir(directory)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).sort();

/**
 * Names the tools each file in agent/tools registers. Eve names a file's single tool after the file; a
 * file returning a tool set names each tool by its key. A key counts as a tool when its value is
 * `defineTool(…)`, a `…Tool(…)` factory call, or a variable the same file assigns from `defineTool(…)`.
 */
function toolNamesIn(file: string, source: string) {
  const assigned = new Set([...source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*defineTool\(/g)].map((match) => match[1]));
  const keyed = new Set<string>();
  for (const [, key, value, call] of source.matchAll(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)*):\s*([A-Za-z]\w*)(\s*\()?/g)) {
    if (call ? value === "defineTool" || /Tool$/.test(value) : assigned.has(value)) keyed.add(key);
  }
  return keyed.size ? [...keyed] : [basename(file, ".ts")];
}

async function registeredTools() {
  const directory = join(agent, "tools");
  const names = new Set<string>();
  for (const file of await sources(directory)) {
    for (const name of toolNamesIn(file, await readFile(join(directory, file), "utf8"))) names.add(name);
  }
  return names;
}

/** Built-in skills are agent/skills files that export one fixed skill; managed skills are the folders in skills/. */
async function registeredSkills() {
  const names = new Set<string>();
  const directory = join(agent, "skills");
  for (const file of await sources(directory)) {
    const source = await readFile(join(directory, file), "utf8");
    if (/defineSkill\(/.test(source) && !/export default defineDynamic\(\s*async/.test(source)) names.add(basename(file, ".ts"));
  }
  for (const entry of await readdir(join(root, "skills"), { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith(".")) names.add(entry.name);
  }
  return names;
}

test("tool names are read from both single-tool files and tool sets", () => {
  assert.deepEqual(toolNamesIn("bash.ts", "export default defineDynamic(({ session }) => bashTool(session));"), ["bash"]);
  assert.deepEqual(toolNamesIn("docs.ts", "return { publish_doc: publishDocTool(), export_doc_pdf: exportDocPdfTool() };"), ["publish_doc", "export_doc_pdf"]);
  assert.deepEqual(toolNamesIn("r.ts", "const cancel = defineTool({});\nreturn { cancel_scheduled_task: cancel, list_tasks: defineTool({}) };"), ["cancel_scheduled_task", "list_tasks"]);
  assert.deepEqual(toolNamesIn("aisa.ts", "aisa_run: defineTool({ execute() { lookup({ include_arguments_schema: true }) } })"), ["aisa_run"]);
  // A one-word key in a tool set is a tool too (found in review: it used to fall through unreported).
  assert.deepEqual(toolNamesIn("c.ts", "return { connector_get_action: defineTool({}), manualprobe: defineTool({}) };"), ["connector_get_action", "manualprobe"]);
  // A type annotation or a non-call value is not a tool.
  assert.deepEqual(toolNamesIn("t.ts", "function f(tool: DynamicTool, kind: string) {}\nreturn { run: defineTool({ kind: once }) };"), ["run"]);
});

test("tools have a shipped or registered beta topic and skills have a shipped topic", async () => {
  const manual = await compileManual(root);
  const shipped = manual.topics.filter((topic) => topic.status === "shipped");
  const beta = manual.topics.filter(topic => topic.status === "beta" && manual.unreleased.some(entry => entry.id === topic.id));
  const tools = new Set([...shipped, ...beta].flatMap((topic) => topic.coversTools));
  const skills = new Set(shipped.flatMap((topic) => topic.coversSkills));
  const missingTools = [...await registeredTools()].filter((name) => !tools.has(name)).sort();
  const missingSkills = [...await registeredSkills()].filter((name) => !skills.has(name)).sort();
  assert.deepEqual(missingTools, [], `add these tools to coversTools of a shipped or registered beta topic in knowledge/manual/: ${missingTools.join(", ")}`);
  assert.deepEqual(missingSkills, [], `add these skills to coversSkills of a shipped topic in knowledge/manual/: ${missingSkills.join(", ")}`);
});

test("the manual names no tool or skill that no longer exists", async () => {
  const manual = await compileManual(root);
  const [tools, skills] = await Promise.all([registeredTools(), registeredSkills()]);
  const stale = manual.topics.flatMap((topic) => [
    ...topic.coversTools.filter((name: string) => !tools.has(name)).map((name: string) => `${topic.id}: tool ${name}`),
    ...topic.coversSkills.filter((name: string) => !skills.has(name)).map((name: string) => `${topic.id}: skill ${name}`),
  ]);
  assert.deepEqual(stale, [], `remove or rename these entries in knowledge/manual/: ${stale.join("; ")}`);
});
