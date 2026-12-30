import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { it } from "node:test";

// Next cannot dispatch workflow commands, even if an embedded agent test supplies a session.
it("keeps eve/server imports in the agent, including helpers called by Next handlers", () => {
  const root = resolve(import.meta.dirname, "../..");
  const files = globSync("{app,lib,components}/**/*.{ts,tsx}", { cwd: root });
  assert.ok(files.includes("app/api/approvals/[token]/route.ts"));
  const offenders = files.filter(file => !file.includes(".test.") &&
    /["']eve\/server["']/.test(readFileSync(resolve(root, file), "utf8")));
  assert.deepEqual(offenders, [], "Move session commands into an Eve channel route: " + offenders.join(", "));
});
