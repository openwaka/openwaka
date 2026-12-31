import { createHash, randomUUID } from "node:crypto";
import { syncPluginServices, writeZip, type ObjectStore } from "@waka/db";

import { selectPlugin } from "./plugin-preview";
import { zipUploadFiles } from "./skill-upload";

type Selection = NonNullable<Awaited<ReturnType<typeof selectPlugin>>>;
/** `listed` is the entry of our list (lib/plugin-list.ts) that named the repository, directory and commit. */
type Origin = { github?: string; commit?: string; branch?: string | null; listed?: string };
export type Installed = Selection["plugin"] & Origin & {
  id: string;
  fingerprint: string;
  previousFingerprint?: string;
  retiredFingerprint?: string;
  toggleId?: string;
  installedAt: string;
  enabled: boolean;
  removing?: true;
  servicesPending?: true;
};

export function pluginSkillName(plugin: string, skill: string) {
  const prefix = plugin.replaceAll(".", "_");
  const full = prefix + "--" + skill;
  if (full.length <= 64) return full;
  // Leave room for the namespace, a readable skill name and a digest of both uncut names.
  const digest = createHash("sha256").update(full).digest("hex").slice(0, 12);
  const left = prefix.slice(0, Math.max(24, 49 - skill.length)).replace(/[-_]+$/, "");
  const right = skill.slice(0, 49 - left.length).replace(/-$/, "");
  return left + "--" + right + "-" + digest;
}

export const packageKey = (orgId: string, item: Installed) =>
  orgId + "/meta/plugins/" + item.name + "/" + item.fingerprint + "/" + item.id + ".zip";
const conflict = { ok: false, status: 409, error: "conflict" } as const;

/** Only the index publishes a package. Never replace bytes in place or reuse an installation's key. */
async function index(objects: ObjectStore, orgId: string) {
  const key = orgId + "/meta/plugins.json";
  const found = await objects.get(key);
  const items: Installed[] = found ? JSON.parse(Buffer.from(found.bytes).toString()) : [];
  return {
    items,
    async save(next: Installed[]) {
      const result = await objects.put(key, Buffer.from(JSON.stringify(next)),
        found ? { ifMatch: found.meta.etag } : { ifAbsent: true });
      return result.status === "written";
    },
  };
}

export async function installedPlugins(objects: ObjectStore, orgId: string) {
  return (await index(objects, orgId)).items;
}

/** Publish unavailable first. Only a successful sync for this exact archive can make its service rows usable. */
async function finishServices(objects: ObjectStore, orgId: string, item: Installed, endpoints?: Map<string, string>) {
  if (!item.servicesPending) return item;
  if (!endpoints) {
    const archive = await objects.get(packageKey(orgId, item));
    if (!archive) throw new Error("Missing plugin archive");
    const selected = await selectPlugin(zipUploadFiles(archive.bytes), "");
    if (!selected || selected.plugin.name !== item.name) throw new Error("Invalid plugin archive");
    endpoints = selected.endpoints;
  }
  const same = (row: Installed) => row.id === item.id && row.fingerprint === item.fingerprint && !row.removing;
  const synced = await syncPluginServices(orgId, item.id, endpoints, async () =>
    (await installedPlugins(objects, orgId)).some(row => same(row) && row.servicesPending));
  const { items, save } = await index(objects, orgId);
  const current = items.find(same);
  if (!current || !current.servicesPending) return current;
  const ready = { ...current };
  delete ready.servicesPending;
  if (synced && await save(items.map(row => row === current ? ready : row))) return ready;
  return undefined;
}

function exceedsLimits(items: Installed[], plugin: Selection["plugin"]) {
  return items.reduce((n, p) => n + p.fileCount, plugin.fileCount) > 300 ||
    items.reduce((n, p) => n + p.bytes, plugin.bytes) > 10 * 1024 * 1024;
}

export async function installPlugin(objects: ObjectStore, orgId: string, selection: Selection, origin: Origin, fingerprint: string) {
  const { items, save } = await index(objects, orgId);
  const { plugin, contents } = selection;
  if (items.some(p => p.name === plugin.name)) return { ok: false, status: 409, error: "already_installed" } as const;
  if (exceedsLimits(items, plugin)) {
    return { ok: false, status: 413, error: "team_limit" } as const;
  }
  const item: Installed = { ...plugin, ...origin, fingerprint, id: randomUUID(), installedAt: new Date().toISOString(), enabled: true,
    ...(selection.endpoints.size && { servicesPending: true as const }) };
  const key = packageKey(orgId, item);
  const stored = await objects.put(key, writeZip(contents), { ifAbsent: true });
  if (stored.status !== "written") return conflict;
  // A retry after a lost success response can return a precondition failure as well as throw.
  // Check this installation ID (not just the package name) before deleting its archive.
  const published = await save([...items, item]).catch(error => ({ error }));
  if (published !== true && !(await installedPlugins(objects, orgId)).some(p => p.id === item.id)) {
    await objects.delete(key);
    if (published !== false) throw published.error;
    return conflict;
  }
  const ready = await finishServices(objects, orgId, item, selection.endpoints);
  return ready ? { ok: true, plugin: ready } as const : conflict;
}

/** This version changes even if the admin switches off and back on before confirming. */
export const pluginRevision = (item: Installed) => item.toggleId ?? item.fingerprint;

async function cleanRetired(objects: ObjectStore, orgId: string, item: Installed) {
  if (item.retiredFingerprint) await objects.delete(packageKey(orgId, { ...item, fingerprint: item.retiredFingerprint }));
}

/** Stage immutable bytes, then publish them in one conditional index write. Never reuse a prior archive on A → B → A. */
export async function replacePlugin(objects: ObjectStore, orgId: string, expected: Installed, selection: Selection,
  origin: Origin, digest: string) {
  const { items, save } = await index(objects, orgId);
  const current = items.find(p => p.id === expected.id);
  if (!current || current.removing || current.name !== selection.plugin.name ||
      pluginRevision(current) !== pluginRevision(expected) || current.enabled !== expected.enabled ||
      current.branch !== expected.branch) return conflict;
  if (current.servicesPending) {
    await finishServices(objects, orgId, current);
    return conflict;
  }
  if (exceedsLimits(items.filter(p => p !== current), selection.plugin)) {
    return { ok: false, status: 413, error: "team_limit" } as const;
  }

  // Retry a missed cleanup before discarding its pointer. The current and previous packages stay available.
  await cleanRetired(objects, orgId, current);
  const fingerprint = createHash("sha256").update(digest).update(randomUUID()).digest("hex");
  const item: Installed = { ...selection.plugin, ...origin, id: current.id, installedAt: current.installedAt,
    enabled: current.enabled, fingerprint, previousFingerprint: current.fingerprint, retiredFingerprint: current.previousFingerprint,
    ...((selection.endpoints.size || current.connections.length) && { servicesPending: true as const }) };
  const key = packageKey(orgId, item);
  const stored = await objects.put(key, writeZip(selection.contents), { ifAbsent: true });
  if (stored.status !== "written") return conflict;
  const published = await save(items.map(p => p === current ? item : p)).catch(error => ({ error }));
  if (published !== true) {
    const latest = (await installedPlugins(objects, orgId)).find(p => p.id === item.id);
    if (latest?.fingerprint !== fingerprint && latest?.previousFingerprint !== fingerprint) {
      await objects.delete(key);
      if (published !== false) throw published.error;
      return conflict;
    }
  }
  // A failed delete cannot undo a successful publication. Keep the retired key for retry on update or uninstall.
  await cleanRetired(objects, orgId, item).catch(() => {});
  const ready = await finishServices(objects, orgId, item, selection.endpoints);
  return ready ? { ok: true, plugin: ready } as const : conflict;
}

/** Record an explicit admin choice on a legacy install without changing its archive or enabled state. */
export async function rememberPluginBranch(objects: ObjectStore, orgId: string, id: string, branch: string) {
  const { items, save } = await index(objects, orgId);
  const item = items.find(p => p.id === id);
  if (!item?.github || item.removing || item.branch !== undefined) return false;
  return save(items.map(p => p.id === id ? { ...p, branch } : p));
}

/** Another reviewed commit holds the same files. Only the recorded source moves, never the archive or the switch. */
export async function rememberReviewedSource(objects: ObjectStore, orgId: string, expected: Installed, origin: Origin) {
  const { items, save } = await index(objects, orgId);
  const current = items.find(p => p.id === expected.id);
  if (!current || current.removing || current.fingerprint !== expected.fingerprint) return false;
  return save(items.map(p => p === current ? { ...p, ...origin } : p));
}

export async function changePlugin(objects: ObjectStore, orgId: string, id: string, enabled: boolean | null, expectedRevision?: string) {
  let { items, save } = await index(objects, orgId);
  let current = items.find(item => item.id === id);
  if (enabled !== null && current?.servicesPending && !current.removing) {
    if (!await finishServices(objects, orgId, current)) return conflict;
    ({ items, save } = await index(objects, orgId));
    current = items.find(item => item.id === id);
    if (current?.servicesPending) return conflict;
  }
  if (!current) return { ok: false, status: 404, error: "not_found" } as const;
  if (expectedRevision !== undefined && pluginRevision(current) !== expectedRevision) return conflict;
  if (current.removing && enabled !== null) return conflict;
  if (enabled === current.enabled) return { ok: true, changed: false, plugin: current } as const;
  const next = enabled === null ? { ...current, enabled: false, removing: true as const } : { ...current, enabled, toggleId: randomUUID() };
  if (!current.removing && !await save(items.map(item => item.id === id ? next : item))) return conflict;
  if (enabled !== null) return { ok: true, changed: true, plugin: next } as const;
  // Keep a disabled entry until cleanup succeeds. A retry only deletes this installation's archive.
  if (current.connections.length || current.servicesPending) {
    const removed = await syncPluginServices(orgId, id, new Map(), async () =>
      (await installedPlugins(objects, orgId)).some(row => row.id === id && row.removing));
    if (!removed) return conflict;
  }
  await cleanRetired(objects, orgId, current);
  if (current.previousFingerprint) await objects.delete(packageKey(orgId, { ...current, fingerprint: current.previousFingerprint }));
  await objects.delete(packageKey(orgId, current));
  const latest = await index(objects, orgId);
  if (!latest.items.some(p => p.id === id)) return { ok: true, changed: false, plugin: null } as const;
  if (!await latest.save(latest.items.filter(p => p.id !== id))) return conflict;
  return { ok: true, changed: true, plugin: null } as const;
}
