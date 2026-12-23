// Only --audit contacts the npm registry. Installs and drift checks reuse the checked-in snapshot.
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { report, scan } from "./dependency-audit.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const roles = JSON.parse(read("scripts/dependency-roles.json"));
const output = new URL("docs/dependencies.md", root);
const architecture = new URL("docs/architecture.md", root);
const auditFile = new URL("docs/dependency-audit.json", root);
const refresh = process.argv.includes("--audit");
const link = (label, url) => "[" + label.replaceAll("[", "\\[").replaceAll("]", "\\]") + "](" + url + ")";
const slug = (title) => "#" + title.toLowerCase().replaceAll(" ", "-");
const menu = (titles) => titles.map((title) => link(title, slug(title))).join(" · ");
const reports = {
  "@noble/ciphers": link("Cure53 on 1.0.0, 2024", "https://cure53.de/audit-report_noble-crypto-libs.pdf"),
  "@noble/hashes": link("Cure53 on 1.0.0, 2022", "https://cure53.de/pentest-report_hashing-libs.pdf"),
};

function references(name, version, ecosystem = "npm", includeLookup = true) {
  const query = "type:reviewed+ecosystem:" + ecosystem + "+affects:" + name + "+sort:updated-desc";
  const links = [link("History", "https://github.com/advisories?query=" + query)];
  if (version && includeLookup) {
    const release = name + "@" + version.replaceAll("+", "%2B");
    links.push(link("Version", "https://api.github.com/advisories?ecosystem=" + ecosystem + "&affects=" + release));
  }
  if (ecosystem === "npm" && reports[name]) links.push(reports[name]);
  return links.join(" · ");
}

const binaries = {
  "@pnpm/exe.": "pnpm executable",
  "@oxc-parser/binding-": "Oxc parser binding",
  "@oxc-resolver/binding-": "Oxc module resolver",
  "@typescript/typescript-": "TypeScript compiler",
  "@unrs/resolver-binding-": "Module resolver binding",
  "@esbuild/": "esbuild executable",
  "@img/sharp-libvips-": "libvips image library for Sharp",
  "@img/sharp-": "Sharp image processing binary",
  "@next/swc-": "Next.js compiler binding",
  "@rolldown/binding-": "Rolldown bundler binding",
  "@tailwindcss/oxide-": "Tailwind CSS source scanner",
  "@parcel/watcher-": "Parcel file watcher",
  "@swc/core-": "SWC compiler binary",
  "lightningcss-": "Lightning CSS compiler",
};

function purpose(name) {
  if (name === "pnpm") return "Installs dependencies and runs workspace commands";
  if (name.startsWith("@types/")) return "TypeScript definitions for " + name.slice(7).replace("__", "/");
  if (name.startsWith("@radix-ui/react-use-")) return "Radix UI hook for " + name.slice("@radix-ui/react-use-".length).replaceAll("-", " ");
  for (const [prefix, binary] of Object.entries(binaries)) {
    if (name.startsWith(prefix)) return binary + " for " + name.slice(prefix.length);
  }
  return roles.transitive[name];
}

function splitKey(key) {
  const index = key.lastIndexOf("@");
  if (index <= 0) throw new Error("Expected a pnpm package key, received " + key);
  return [key.slice(0, index), key.slice(index + 1)];
}

function workspace(lock) {
  const packages = new Map();
  const manifests = [];
  for (const [dir, importer] of Object.entries(lock.importers)) {
    const path = posix.join(dir, "package.json");
    manifests.push(link(dir === "." ? "Root" : dir, "../" + path));
    const manifest = JSON.parse(read(path));
    for (const kind of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [name, spec] of Object.entries(manifest[kind] ?? {})) {
        const entry = importer[kind]?.[name];
        if (entry?.specifier !== spec) throw new Error("Run pnpm install to resolve " + name + " in " + path);
        const resolved = entry.version;
        if (resolved.startsWith("link:")) {
          const folder = posix.join(dir, resolved.slice(5));
          const local = JSON.parse(read(folder + "/package.json"));
          packages.set(local.name, { name: local.name, version: local.version, folder });
        } else {
          // pnpm appends patch hashes and peer sets to the version in importer records.
          const version = resolved.split("(")[0];
          const key = name + "@" + version;
          if (!Object.hasOwn(lock.packages, key)) throw new Error("Unsupported lock entry for " + key);
          packages.set(key, { name, version });
        }
      }
    }
  }
  return { packages, manifests };
}

// The sandbox installs these separately at session creation. Never infer its versions from pnpm.
function sandboxPackages() {
  // Only inspect literal installer arguments. Never import or execute the sandbox configuration.
  const source = read("apps/web/agent/sandbox.ts");
  const lines = Array.from(source.matchAll(/^\s*"([^"\n]+)",?\s*$/gm), ([, text]) => text).join(" ");
  const installs = lines.split("&&").filter((command) => command.includes("npm install "));
  const apt = lines.match(/apt-get install ([^&]+)/)?.[1];
  const npm = (global) => installs
    .filter((command) => command.includes("--global") === global)
    .flatMap((command) => command.split(/\s+/).filter((word) => word.includes("@")).map(splitKey));
  const groups = {
    "Ubuntu packages": apt?.trim().split(/\s+/).filter((word) => !word.startsWith("-")).map((name) => [name, "Unpinned"]),
    "Python packages": Array.from(lines.matchAll(/([-\w]+(?:\[\w+\])?)==([\d.]+)/g), ([, n, v]) => [n, v]),
    "Node packages": npm(false),
    "Global command line tools": npm(true),
    "Cloud browser packages": Array.from((read("apps/web/agent/lib/browser-runtime.ts").match(/npm install [^`]+/)?.[0] ?? "")
      .matchAll(/([\w-]+)@([\d.]+)/g), ([, name, version]) => [name, version]),
  };
  for (const [title, entries] of Object.entries(groups)) {
    if (!entries?.length) throw new Error("Check the sandbox install commands for " + title);
  }
  return groups;
}

function workflowActions(parse) {
  const actions = new Set();
  for (const file of readdirSync(new URL(".github/workflows/", root))) {
    if (!/\.ya?ml$/.test(file)) continue;
    for (const job of Object.values(parse(read(".github/workflows/" + file)).jobs)) {
      for (const { uses } of job.steps ?? []) {
        if (uses?.includes("@")) actions.add(uses);
      }
    }
  }
  return [...actions].sort().map(splitKey);
}

function render() {
  // Use the same YAML reader that parses skill metadata in the database package.
  const { parse, parseAllDocuments } = createRequire(new URL("packages/db/package.json", root))("yaml");
  const lockText = read("pnpm-lock.yaml");
  const [manager, lock] = parseAllDocuments(lockText).map((doc) => {
    if (doc.errors.length) throw doc.errors[0];
    return doc.toJS();
  });
  const { packages, manifests } = workspace(lock);
  const patches = parse(read("pnpm-workspace.yaml")).patchedDependencies ?? {};
  const indirect = Object.keys(lock.packages).filter((key) => !packages.has(key)).sort();
  const localCount = [...packages.values()].filter((item) => item.folder).length;
  const tools = sandboxPackages();
  const actions = workflowActions(parse);
  const keys = new Set([...Object.keys(manager.packages), ...Object.keys(lock.packages)]);
  const snapshot = refresh ? scan(lockText, keys) : existsSync(auditFile) ? JSON.parse(readFileSync(auditFile, "utf8")) : null;
  const audit = report(snapshot, lockText, keys);
  if (audit.expired) console.warn("Stale npm snapshot (over 24 hours old). Run pnpm docs:security or see the daily report.");
  const lines = [];
  const missing = new Set();

  function heading(title, note) {
    lines.push("## " + title, "");
    if (note) lines.push(note, "");
  }

  function table() {
    lines.push("| Package | Version | What it does | Security | Patched range |", "| --- | --- | --- | --- | --- |");
  }

  function row(name, url, version, description, links, patched = "—") {
    if (!description) missing.add(name);
    const text = (description || "Description pending").replaceAll("|", "\\|").replaceAll("<", "&lt;");
    lines.push("| " + [link(name, url), version, text, links, patched].join(" | ") + " |");
  }

  function npm(name, version, description, patch, scope = "workspace") {
    const release = version + (patch ? " + " + link("patch", "../" + patch) : "");
    const [status, fixed] = scope === "sandbox" ? ["⚪ Not scanned", "—"] : audit.status(name, version);
    const history = references(name, version, "npm", scope !== "transitive");
    const cell = status + "<br>" + history;
    row(name, "https://www.npmjs.com/package/" + name + "/v/" + version, release, description, cell, fixed);
  }

  const groups = Object.keys(roles.direct);
  lines.push("<!-- Generated by pnpm docs:dependencies. Edit scripts/dependency-roles.json for descriptions. -->",
    "# OpenWaka dependencies", "",
    "[Architecture](architecture.md) · [npm advisories](#npm-advisories) · [Data sharing](privacy.md) · [Permissions](security.md) · [Report a vulnerability](../SECURITY.md)", "",
    "**" + (packages.size - localCount) + " direct third-party packages** and **" + localCount +
    " local packages** across " + manifests.length + " manifests. The [lockfile](../pnpm-lock.yaml) also records " +
    indirect.length.toLocaleString("en-US") + " transitive package versions and " + Object.keys(manager.packages).length +
    " package manager entries. A single installation uses a subset of these platform variants.", "",
    menu(groups.slice(0, 5)), "", menu(groups.slice(5)), "",
    menu(["Sandbox", "GitHub Actions", "Package manager", "Transitive dependencies"]), "",
    "## npm advisories", "", audit.summary, "", audit.details, "",
    "The [pnpm audit](https://pnpm.io/cli/audit) compares upstream npm releases with known advisories. 🟢 **No known advisories** means no match at scan time. Local patches require separate review. ⚪ **Not scanned** covers local code, sandbox installs and GitHub Actions.", "",
    "Package names link to releases. Severity links open individual advisories. **History** covers all releases. **Version** opens [GitHub’s version lookup](https://docs.github.com/en/rest/security-advisories/global-advisories#list-global-security-advisories) as JSON where provided. Independent reports identify the version reviewed.", "",
    "Manifests · " + manifests.join(" · "), "");

  const remaining = new Set(packages.keys());
  for (const [title, entries] of Object.entries(roles.direct)) {
    const ordered = Object.keys(entries).flatMap((name) =>
      [...packages].filter(([key, item]) => remaining.has(key) && item.name === name));
    if (!ordered.length) continue;
    heading(title);
    table();
    for (const [key, { name, version, folder }] of ordered) {
      remaining.delete(key);
      if (folder) row(name, "../" + folder, version, entries[name], "⚪ Not scanned<br>" + link("Project policy", "../SECURITY.md"));
      else npm(name, version, entries[name], patches[key]);
    }
    lines.push("");
  }
  for (const key of remaining) missing.add(packages.get(key).name);

  heading("Sandbox", "The [sandbox setup](../apps/web/agent/sandbox.ts) installs " + Object.values(tools).flat().length +
    " packages separately. The lists exclude the base image contents and additional dependencies resolved at install time. Ubuntu CVE links use source package names from the [Ubuntu package index](https://archive.ubuntu.com/ubuntu/dists/resolute/). Check the installed release and version in your sandbox.");
  for (const [title, entries] of Object.entries(tools)) {
    lines.push("### " + title, "");
    table();
    for (const [name, version] of entries) {
      const description = roles.tools[title][name];
      if (title === "Ubuntu packages") {
        const source = roles.ubuntuSources[name] ?? name;
        row(name, "https://packages.ubuntu.com/search?keywords=" + name + "&searchon=names&suite=all&section=all",
          version, description, "⚪ Not scanned<br>" + link("Ubuntu CVEs", "https://ubuntu.com/security/cves?package=" + source));
      } else if (title === "Python packages") {
        const base = name.split("[")[0];
        row(name, "https://pypi.org/project/" + base + "/" + version + "/", version, description, "⚪ Not scanned<br>" + references(base, version, "pip"));
      } else npm(name, version, description, undefined, "sandbox");
    }
    lines.push("");
  }

  heading("GitHub Actions", "The [workflows](../.github/workflows) reference tags that can move.");
  table();
  for (const [name, tag] of actions) {
    row(name, "https://github.com/" + name + "/tree/" + tag, tag, roles.tools["GitHub Actions"][name], "⚪ Not scanned<br>" + references(name, null, "actions"));
  }
  lines.push("");
  heading("Package manager", "The first lockfile document records pnpm and its platform executables.");
  table();
  for (const key of Object.keys(manager.packages).sort((a, b) => Number(a.startsWith("@")) - Number(b.startsWith("@")))) {
    const [name, version] = splitKey(key);
    npm(name, version, purpose(name));
  }
  lines.push("");
  heading("Transitive dependencies", "Each package and version appears once, even when different peer combinations use it. Platform binaries include targets beyond the current host.");
  const index = Object.groupBy(indirect, (key) =>
    key.startsWith("@") ? "Scoped " + key[1].toUpperCase() : key[0].toUpperCase());
  for (const scoped of [true, false]) {
    const labels = Object.keys(index).filter((label) => label.startsWith("Scoped ") === scoped).sort();
    lines.push((scoped ? "**Scoped**  " : "**Unscoped**  ") + labels.map((label) => link(label.at(-1), slug(label))).join(" · "), "");
  }
  for (const [label, keys] of Object.entries(index)) {
    lines.push("### " + label, "");
    table();
    for (const key of keys) {
      const [name, version] = splitKey(key);
      npm(name, version, purpose(name), patches[key], "transitive");
    }
    lines.push("", "[Back to transitive index](#transitive-dependencies)", "");
  }
  if (missing.size) throw new Error("Add descriptions in scripts/dependency-roles.json for " + [...missing].join(", "));
  return { catalog: lines.join("\n"), audit, snapshot };
}

function update() {
  const { catalog, audit, snapshot } = render();
  const page = readFileSync(architecture, "utf8");
  const block = /<!-- npm-audit:start -->[\s\S]*?<!-- npm-audit:end -->/g;
  if (page.match(block)?.length !== 1) throw new Error("Expected one npm-audit block in docs/architecture.md");
  const summary = page.replace(block, () => "<!-- npm-audit:start -->\n" + audit.summary + "\n<!-- npm-audit:end -->");
  const files = new Map([[output, catalog], [architecture, summary]]);
  if (refresh) {
    files.set(auditFile, JSON.stringify(snapshot, null, 2) + "\n");
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, audit.summary + "\n\n" + audit.details + "\n");
    }
    if (snapshot.unavailable) process.exitCode = 1;
  }
  for (const [file, contents] of files) {
    if (existsSync(file) && readFileSync(file, "utf8") === contents) continue;
    if (process.argv.includes("--check")) throw new Error("Run pnpm docs:dependencies and commit the generated pages");
    writeFileSync(file, contents);
    console.log("Updated", posix.basename(file.pathname));
  }
}

if (process.argv.includes("--on-install")) {
  // Filtered or production installs may lack the documentation inputs. Never block installation.
  if (!process.env.CI && !process.env.VERCEL) {
    try {
      update();
    } catch (error) {
      console.warn("Could not refresh docs/dependencies.md:", error.message);
    }
  }
} else {
  update();
}
