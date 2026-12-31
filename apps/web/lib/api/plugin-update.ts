import { createHash } from "node:crypto";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import { pluginPreviewEnabled } from "../feature-flags";
import { listedSource, reviewedUpdate } from "../plugin-list";
import { workspaceBlobStore } from "./blob-runtime";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { forgetPluginChecks, registerPluginChecks, savePluginCheck } from "./plugin-checks";
import { comparePlugin } from "./plugin-diff";
import { selectPlugin } from "./plugin-preview";
import { installedPlugins, packageKey, pluginRevision, rememberPluginBranch, rememberReviewedSource, replacePlugin, type Installed } from "./plugin-store";
import { GitHubRateLimit, pluginBranchFiles, validBranch, type GitHubCheckBatch } from "./skill-github";
import { SKILL_UPLOAD_LIMITS, zipUploadFiles } from "./skill-upload";

export type { PluginComparison } from "./plugin-diff";

// Stored only on the server. The browser gets a one-time review id. Chat uses its native approval pin.
export const pluginUpdatePin = z.strictObject({
  id: z.uuid(), name: z.string(), revision: z.string(), enabled: z.boolean(),
  branch: z.string().nullish(), commit: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
type Pin = z.infer<typeof pluginUpdatePin>;
type Input = FormDataEntryValue | null;
const invalid = { ok: false, error: "invalid_package", status: 400 } as const;
const unavailable = { ok: false, error: "source", status: 400 } as const;
const conflict = { ok: false, error: "conflict", status: 409 } as const;

const changedState = { ...conflict, stateChanged: true } as const;

async function installation(actor: OrgActor, id: string) {
  if (!isOrgAdminRole(actor.role)) return { ok: false, error: "forbidden", status: 403 } as const;
  const missing = { ok: false, error: "not_found", status: 404 } as const;
  if (!await pluginPreviewEnabled(actor.organizationId)) return missing;
  const objects = workspaceBlobStore().objects();
  const item = (await installedPlugins(objects, actor.organizationId)).find(p => p.id === id && !p.removing);
  return item ? { ok: true, objects, item } as const : missing;
}

export async function githubCandidate(item: Installed, ref: string | null, pinned?: string, batch?: GitHubCheckBatch) {
  const repo = await pluginBranchFiles(item.github!, ref ?? "", pinned, batch);
  const files = item.directory ? repo.files.filter(f => f.path.normalize("NFC").startsWith(item.directory + "/")) : repo.files;
  const candidate = await selectPlugin(files, item.directory);
  if (!candidate || candidate.plugin.name !== item.name) throw new Error("Plugin unavailable.");
  return { candidate, github: repo.github, commit: repo.commit };
}

async function candidateFor(item: Installed, zip: Input, choice: Input, pinned?: Pin) {
  const hash = createHash("sha256");
  let candidate, github, commit, branch;
  if (item.github) {
    const ref = item.branch === undefined ? choice : item.branch;
    // A plugin from our list has no branch. Its only possible update is the commit that the list names now.
    const listed = ref === null ? reviewedUpdate(item) : undefined;
    if (zip !== null || (choice !== null && item.branch !== undefined)) return invalid;
    if ((ref !== null || !listed) && !validBranch(ref)) return invalid;
    branch = ref;
    if (pinned && (!pinned.commit || pinned.branch !== ref || (listed && pinned.commit !== listed.commit))) return conflict;
    try {
      ({ candidate, github, commit } = await githubCandidate(
        listed ? { ...item, github: listedSource(listed) } : item, ref, listed?.commit ?? pinned?.commit));
      hash.update(JSON.stringify([github, branch, item.directory]));
      for (const file of candidate?.contents ?? []) {
        hash.update(JSON.stringify([file.path, !!file.executable, file.bytes.length])).update(file.bytes);
      }
    } catch (error) {
      if (error instanceof GitHubRateLimit) return { ok: false, error: "rate_limit", status: 429 } as const;
      return unavailable;
    }
  } else {
    if (!(zip instanceof File) || choice !== null || pinned?.commit) return invalid;
    if (zip.size > SKILL_UPLOAD_LIMITS.zipBytes) return { ok: false, error: "too_large", status: 413 } as const;
    try {
      const bytes = new Uint8Array(await zip.arrayBuffer());
      hash.update(bytes);
      candidate = await selectPlugin(zipUploadFiles(bytes), item.directory, true);
    } catch { return invalid; }
  }
  if (!candidate || candidate.plugin.name !== item.name) return item.github ? unavailable : invalid;
  const digest = hash.digest("hex");
  if (pinned && pinned.digest !== digest) return conflict;
  const pin: Pin = { id: item.id, name: item.name, revision: pluginRevision(item), enabled: item.enabled, branch, commit, digest };
  return { ok: true, candidate, origin: { github, commit, branch, listed: item.listed }, pin } as const;
}

function matches(pin: Pin, item: Installed) {
  return item.id === pin.id && item.name === pin.name && pluginRevision(item) === pin.revision &&
    item.enabled === pin.enabled && item.branch === pin.branch;
}

/** Only the console accepts a ZIP or branch choice. Approval retries must show the original revision. */
export async function checkPluginUpdate(actor: OrgActor, id: string, zip: Input = null, choice: Input = null,
  options: { details?: boolean; pinned?: Pin } = {}) {
  const current = await installation(actor, id);
  if (!current.ok) return current;
  const { item, objects } = current;
  const orgId = actor.organizationId;
  const record = (outcome: "changed" | "same" | "unavailable" | "invalid" | "conflict") => {
    if (options.pinned) return;
    captureProductEvent("waka_plugin_update_checked", { orgId, userId: actor.userId, source: actor.source },
      { source_kind: item.github ? "github" : "zip", outcome });
  };
  if (actor.source === "agent" && (choice !== null || zip !== null || !item.github || !item.branch)) return invalid;
  if (options.pinned && !matches(options.pinned, item)) return changedState;
  const started = Date.now();
  const save = async (outcome?: { commit: string; changed: boolean; version?: string }) => {
    if (options.pinned || !item.github) return;
    const current = outcome && typeof choice === "string" ? { ...item, branch: choice } : item;
    await savePluginCheck(orgId, current, started, outcome).catch(() => console.warn("Could not cache the plugin comparison."));
  };
  const result = await candidateFor(item, zip, choice, options.pinned);
  if (!result.ok) {
    const failed = result.error === "source" || result.error === "rate_limit";
    if (failed) await save();
    record(failed ? "unavailable" : result.error === "conflict" ? "conflict" : "invalid");
    return result;
  }
  const archive = await objects.get(packageKey(orgId, item));
  const diff = archive && await comparePlugin(item, archive.bytes, result.candidate, !actor.source && !!options.details).catch(() => null);
  if (!diff) { await save(); record("unavailable"); return unavailable; }
  if (typeof choice === "string" && !await rememberPluginBranch(objects, orgId, id, choice)) {
    record("conflict");
    return conflict;
  }
  if (item.listed && !diff.changed && !await rememberReviewedSource(objects, orgId, item, result.origin)) {
    record("conflict");
    return conflict;
  }
  if (result.pin.commit) await save({ commit: result.pin.commit, changed: diff.changed, version: diff.version });
  record(diff.changed ? "changed" : "same");
  return { ok: true, diff, pin: diff.changed ? result.pin : undefined, installedVersion: item.version,
    installedSkills: item.skills.map(skill => skill.name) } as const;
}

/** Caller has claimed the admin's one-time review. Never read a moving branch or trust a client-selected URL. */
export async function applyPluginUpdate(actor: OrgActor, pin: Pin, zip: Input = null) {
  const current = await installation(actor, pin.id);
  if (!current.ok) return current;
  const { item, objects } = current;
  if (!matches(pin, item)) return changedState;
  if (actor.source === "agent" && (!item.github || !item.branch || zip !== null)) return conflict;
  const result = await candidateFor(item, zip, null, pin);
  if (!result.ok) return result;
  const { organizationId: orgId, userId, source } = actor;
  if (!await pluginPreviewEnabled(orgId)) return conflict;
  const saved = await replacePlugin(objects, orgId, item, result.candidate, result.origin, pin.digest);
  if (saved.ok) {
    await forgetPluginChecks(orgId, item.id, item);
    await registerPluginChecks(orgId, [saved.plugin]);
    captureProductEvent("waka_plugin_changed", { orgId, userId, source }, { action: "update", from_list: !!item.listed });
  }
  return saved.ok ? { ok: true, plugin: item.name, enabled: item.enabled } as const : saved;
}
