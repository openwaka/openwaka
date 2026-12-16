import assert from "node:assert/strict";
import test from "node:test";
import { report, scan } from "./dependency-audit.mjs";

const keys = new Set(["@team/example@1.0.0", "@team/example@2.0.0", "helper@1.0.0"]);
const lock = "workspace lock\n";
const example = {
  module_name: "@team/example", severity: "moderate", github_advisory_id: "GHSA-1234-abcd-5678",
  patched_versions: ">=2.0.0", findings: [{ version: "1.0.0", paths: ["a", "b"] }],
};
const helper = {
  ...example, module_name: "helper", severity: "low", github_advisory_id: "GHSA-5678-abcd-1234",
  patched_versions: "<0.0.0",
};

function response(advisories, totalDependencies = keys.size) {
  const vulnerabilities = { low: 0, high: 0, critical: 0, moderate: 0, info: 0 };
  for (const advisory of advisories) vulnerabilities[advisory.severity]++;
  return {
    status: advisories.length ? 1 : 0,
    stdout: JSON.stringify({
      advisories: Object.fromEntries(advisories.map((a, i) => [a.advisoryKey ?? String(i + 1), a])),
      metadata: { totalDependencies, vulnerabilities },
    }),
  };
}

test("production and all count distinct advisories, even for multiple paths and versions", () => {
  const both = { ...example, findings: [...example.findings, { version: "2.0.0" }] };
  const snapshot = scan(lock, keys, (prod) => prod ? response([example], 1) : response([both, helper]));
  const audit = report(snapshot, lock, keys);
  assert.match(audit.summary, /Moderate \| 1 \| 1/);
  assert.match(audit.summary, /Low \| 0 \| 1/);
  assert.match(audit.details, /@team\/example@1\.0\.0 \| Production/);
  assert.match(audit.details, /@team\/example@2\.0\.0 \| Dev only/);
  assert.equal(audit.status("helper", "1.0.0")[1], "No fix listed");
});

test("accepts multiple advisory entries sharing one GHSA across distinct version ranges", () => {
  const v1 = { ...example, advisoryKey: "1253089", patched_versions: ">=1.0.1", findings: [{ version: "1.0.0", paths: ["a"] }] };
  const v2 = { ...example, advisoryKey: "1253088", patched_versions: ">=2.0.1", findings: [{ version: "2.0.0", paths: ["b"] }] };
  const snapshot = scan(lock, keys, (prod) => prod ? response([v1, v2], 2) : response([v1, v2, helper]));
  const audit = report(snapshot, lock, keys);
  assert.match(audit.summary, /Moderate \| 1 \| 1/);
  assert.match(audit.summary, /Low \| 0 \| 1/);
  assert.match(audit.details, /@team\/example@1\.0\.0 \| Production \| .* \| ≥1\.0\.1 \|/);
  assert.match(audit.details, /@team\/example@2\.0\.0 \| Production \| .* \| ≥2\.0\.1 \|/);
  assert.equal(audit.status("@team/example", "1.0.0")[1], "≥1.0.1");
  assert.equal(audit.status("@team/example", "2.0.0")[1], "≥2.0.1");
});

test("matches exact versions and links each advisory with its corresponding fix", () => {
  const second = { ...helper, module_name: example.module_name, patched_versions: ">=1.5.0" };
  const snapshot = scan(lock, keys, () => response([example, second]));
  const audit = report(snapshot, lock, keys);
  const [badges, fix] = audit.status("@team/example", "1.0.0");
  for (const item of [example, second]) assert.ok(badges.includes("/advisories/" + item.github_advisory_id));
  assert.match(fix, /individual fixes/);
  assert.match(audit.details, /≥1\.5\.0/);
  assert.match(audit.details, /≥2\.0\.0/);
  assert.match(audit.status("@team/example", "2.0.0")[0], /No known advisories/);
});

test("a valid empty result differs from a failed, incomplete or mismatched registry response", (t) => {
  t.mock.method(console, "error", () => {});
  const clean = response([]);
  assert.match(report(scan(lock, keys, () => clean), lock, keys).summary, /Total advisories\*\* \| \*\*0\*\* \| \*\*0\*\*/);
  for (const run of [
    () => ({ status: 1, stdout: "registry timeout" }),
    () => ({ status: 1, stdout: '{"error":"offline"}' }),
    () => ({ ...clean, status: 1 }),
    () => response([], 1),
    () => response([{ ...example, module_name: "unexpected" }]),
    (prod) => prod ? response([helper]) : clean,
    (prod) => prod ? { status: 1, stdout: "{}" } : clean,
    () => ({
      status: 1,
      stdout: JSON.stringify({
        advisories: { "1": example, "2": { ...example, findings: [{ version: "2.0.0", paths: ["b"] }] } },
        metadata: { totalDependencies: keys.size, vulnerabilities: { low: 0, high: 0, critical: 0, moderate: 1, info: 0 } },
      }),
    }),
    () => response([
      { ...example, advisoryKey: "1", patched_versions: ">=1.0.1" },
      { ...example, advisoryKey: "2", patched_versions: ">=2.0.0" },
    ]),
  ]) {
    const audit = report(scan(lock, keys, run), lock, keys);
    assert.match(audit.summary, /Unavailable/);
    assert.doesNotMatch(audit.summary, /Total advisories/);
    assert.match(audit.status("@team/example", "1.0.0")[0], /Unavailable/);
  }
});

test("a lock change invalidates badges and a 24-hour expiry leaves dated output reproducible", (t) => {
  const snapshot = scan(lock, keys, () => response([]));
  assert.match(report(null, lock, keys).summary, /Unavailable/);
  assert.match(report(snapshot, "new lock", keys).status("helper", "1.0.0")[0], /Stale/);
  const fresh = report(snapshot, lock, keys);
  assert.equal(fresh.expired, false);
  t.mock.method(Date, "now", () => Date.parse(snapshot.checkedAt) + 86400000);
  const expired = report(snapshot, lock, keys);
  assert.equal(expired.expired, true);
  assert.match(expired.summary, /Stale after/);
  assert.equal(expired.summary, fresh.summary);
});
