import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = fileURLToPath(new URL("../apps/web", import.meta.url));
const eveRoot = dirname(createRequire(join(web, "package.json")).resolve("eve/package.json"));

// A deployment bundles these tools with everything they import, and a Node builtin or the database client fails that
// build. Nothing else in CI builds the agent, so the error would first show in the deployment.
test("the agent's workflow tools can be bundled", async (t) => {
  const { WorkflowBundleBuilder } = await import(pathToFileURL(join(eveRoot, "dist/src/internal/workflow-build/builder.js")).href);
  const files = globSync("agent/**/*.ts", { cwd: web }).filter((file) => !file.endsWith(".test.ts")).map((file) => join(web, file))
    .filter((file) => /^\s*["']use workflow["'];?/m.test(readFileSync(file, "utf8")));
  assert.ok(files.length, "no file with a \"use workflow\" function was found");
  const outDir = await mkdtemp(join(tmpdir(), "waka-workflow-bundle-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const builder = new WorkflowBundleBuilder({
    appRoot: web, rootDir: eveRoot, outDir, agentName: "waka", authoredWorkflowModules: { directiveModules: files, workflowModules: files },
  });
  const { manifest } = await builder.createWorkflowsBundle({
    appWorkflowFiles: files, frameworkSerdeFiles: [], frameworkWorkflowFiles: [],
    outfile: join(outDir, "workflows.mjs"), stepRegistrationsPath: join(outDir, "steps.mjs"),
  });
  assert.equal(Object.keys(manifest.workflows).length, files.length);
});
