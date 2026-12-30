import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const levels = {
  critical: "🔴 Critical",
  high: "🟠 High",
  moderate: "🟡 Moderate",
  low: "🔵 Low",
  info: "🔹 Info",
};
const rank = (level) => Object.keys(levels).indexOf(level);
const day = 86400000;
const latest = "[Daily reports](https://github.com/setall-ai/openwaka/actions/workflows/dependency-audit.yml?query=branch%3Amain)";
const fingerprint = (lock) => createHash("sha256").update(lock.replaceAll("\r\n", "\n")).digest("hex");
const timestamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const key = (item) => item.name + "@" + item.version;
const identity = (item) => key(item) + "/" + item.id;
const advisory = (item, text) => "[" + text + "](https://github.com/advisories/" + item.id + ")";

function validate(item, packages) {
  if (!packages.has(key(item)) || !Object.hasOwn(levels, item.severity) ||
      !/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(item.id) ||
      typeof item.patched !== "string" || !/^[a-zA-Z0-9.<>=~^*+| -]*$/.test(item.patched)) {
    throw new Error("Unrecognized advisory or version outside the lockfile");
  }
}

function runAudit(prod) {
  return spawnSync("pnpm", [
    "audit", "--json", "--audit-level", "info", "--registry=https://registry.npmjs.org", ...(prod ? ["--prod"] : []),
  ], { encoding: "utf8", timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
}

// pnpm exits 1 for findings AND for errors. Never interpret failed or partial output as zero findings.
function parseAudit(result, packages) {
  if (result.error || ![0, 1].includes(result.status)) throw new Error("pnpm audit could not run");
  const { metadata, advisories, error } = JSON.parse(result.stdout);
  const count = metadata?.totalDependencies;
  if (error || !advisories || Array.isArray(advisories) || typeof advisories !== "object" ||
      !Number.isInteger(count) || count < 1 || !metadata.vulnerabilities || metadata.ignoredTotal > 0 ||
      Object.values(metadata.ignoredVulnerabilities ?? {}).some(Boolean)) {
    throw new Error("Incomplete registry audit");
  }
  const items = new Map();
  const entries = Object.values(advisories);
  for (const entry of entries) {
    if (!entry.findings?.length) throw new Error("Missing affected versions");
    for (const { version } of entry.findings) {
      const item = {
        name: entry.module_name, version, severity: entry.severity, id: entry.github_advisory_id,
        patched: entry.patched_versions ?? "",
      };
      validate(item, packages);
      const id = identity(item);
      const existing = items.get(id);
      if (existing && (existing.severity !== item.severity || existing.patched !== item.patched)) {
        throw new Error("Conflicting advisory entries for the same package version");
      }
      items.set(id, item);
    }
  }
  for (const severity of Object.keys(levels)) {
    const matches = entries.filter((entry) => entry.severity === severity).length;
    if (metadata.vulnerabilities[severity] !== matches) throw new Error("Advisory counts differ from the pnpm summary");
  }
  if (result.status !== Number(items.size > 0)) throw new Error("Unexpected pnpm audit exit status");
  return { count, items };
}

export function scan(lock, packages, run = runAudit) {
  const checkedAt = new Date().toISOString();
  const lockSha256 = fingerprint(lock);
  try {
    const all = parseAudit(run(false), packages);
    const prod = parseAudit(run(true), packages);
    if (all.count < packages.size || prod.count > all.count) throw new Error("Incomplete dependency coverage");
    for (const [id, item] of prod.items) {
      const match = all.items.get(id);
      if (!match || match.severity !== item.severity || match.patched !== item.patched) {
        throw new Error("Production and full audits disagree. Retry both scans.");
      }
    }
    const findings = [...all.items.values()].map((item) => ({ ...item, production: prod.items.has(identity(item)) }));
    findings.sort((a, b) => rank(a.severity) - rank(b.severity) || identity(a).localeCompare(identity(b), "en"));
    return { checkedAt, lockSha256, production: prod.count, all: all.count, findings };
  } catch (error) {
    // Do not publish the registry response, filesystem paths or environment data.
    console.error("Dependency audit unavailable.", error instanceof SyntaxError ? "Invalid registry response." : error.message);
    return { checkedAt, lockSha256, unavailable: true };
  }
}

function counts(findings, columns) {
  const distinct = (items) => new Set(items.map((item) => item.id)).size;
  return [...columns.map((level) => distinct(findings.filter((item) => item.severity === level))), distinct(findings)];
}

function patched(range) {
  if (!range || range === "<0.0.0") return "No fix listed";
  return range.replaceAll(">=", "≥").replaceAll("<=", "≤").replaceAll("<", "&lt;").replaceAll("|", "\\|");
}

export function report(snapshot, lock, packages) {
  const checked = Date.parse(snapshot?.checkedAt);
  const stale = snapshot && snapshot.lockSha256 !== fingerprint(lock);
  if (!snapshot || stale || snapshot.unavailable || !Number.isFinite(checked) || !Array.isArray(snapshot.findings) ||
      !Number.isInteger(snapshot.all) || snapshot.all < packages.size || !Number.isInteger(snapshot.production) ||
      snapshot.production < 1 || snapshot.production > snapshot.all) {
    const status = stale ? "Stale" : "Unavailable";
    const reason = stale ? "The lockfile changed." : "No complete npm audit is available.";
    const when = Number.isFinite(checked) ? " Last attempt " + timestamp(checked) + "." : "";
    return {
      summary: "**⚪ " + status + "** · " + reason + when + " Run pnpm docs:security to refresh. " + latest,
      details: "",
      status: () => ["⚪ " + status, "—"],
    };
  }

  const { findings, production, all } = snapshot;
  const byPackage = new Map();
  for (const item of findings) {
    validate(item, packages);
    if (!byPackage.has(key(item))) byPackage.set(key(item), []);
    byPackage.get(key(item)).push(item);
  }
  const columns = Object.keys(levels).filter((s) => s !== "info" || findings.some((f) => f.severity === s));
  const prod = findings.filter((item) => item.production);
  const productionCounts = counts(prod, columns);
  const allCounts = counts(findings, columns);
  const summary = [
    "**npm registry** · " + timestamp(checked) + " · Stale after " + timestamp(checked + day) + " · " + latest, "",
    "| Severity | Production (" + production.toLocaleString("en-US") + ") | All (" + all.toLocaleString("en-US") + ") |",
    "| --- | ---: | ---: |",
    ...columns.map((level, i) => "| " + levels[level] + " | " + productionCounts[i] + " | " + allCounts[i] + " |"),
    "| **Total advisories** | **" + productionCounts.at(-1) + "** | **" + allCounts.at(-1) + "** |", "",
    "The full scan includes development dependencies. It matched **" + byPackage.size +
      " package versions**, including **" + new Set(prod.map(key)).size + " in production**. " +
      "Each advisory counts once per scan. Actual exposure depends on which code runs.",
  ].join("\n");

  const details = findings.length ? [
    "| Package | Scope | Severity | Advisory | Patched range |", "| --- | --- | --- | --- | --- |",
    ...findings.map((item) => "| " + key(item) + " | " + (item.production ? "Production" : "Dev only") +
      " | " + levels[item.severity] + " | " + advisory(item, item.id) + " | " + patched(item.patched) + " |"),
  ].join("\n") : "The registry returned no matching advisories.";

  function status(name, version) {
    const matches = byPackage.get(name + "@" + version);
    if (!matches) return ["🟢 No known advisories", "—"];
    const grouped = Object.groupBy(matches, (f) => f.severity);
    const badges = Object.entries(grouped).map(([severity, items]) => {
      if (items.length === 1) return advisory(items[0], levels[severity]);
      return levels[severity] + " ×" + items.length + " " + items.map((a, i) => advisory(a, String(i + 1))).join(" · ");
    });
    const ranges = [...new Set(matches.map((item) => patched(item.patched)))];
    return [badges.join("<br>"), ranges.length === 1 ? ranges[0] : "[See individual fixes](#npm-advisories)"];
  }
  // Keep the historical Markdown reproducible. A check on a later day must not rewrite a contributor's tree.
  return { summary, details, status, expired: Date.now() >= checked + day };
}
