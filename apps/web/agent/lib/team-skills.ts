import {
  type ConnectionAccount, listSkillFolders, ObjectFileSystem, SKILLS_DIR, SKILL_FILE, validateSkillFile, type BlobStore,
} from "@waka/db";
import { preferredPlatform } from "../../lib/integration-platforms";
import { chatConnectionAccounts } from "./connector-accounts";
import { enabledPluginSkills, pluginArchives, pluginAssets } from "./plugin-skills";

export function requiredToolGuidance(tools: string[]): string {
  return tools.length ? "\n\nThis skill requires: " + tools.join(", ") + ". If a required tool is unavailable, explain the gap." : "";
}

// Account hints are optional. A failed lookup does not mean the user needs to connect.
export async function skillConnectionAccounts(orgId: string, userId: string | null, personalOnly: boolean, externalOnly: boolean, department: boolean) {
  try {
    return await chatConnectionAccounts(orgId, userId, personalOnly, undefined, externalOnly, department);
  } catch {
    console.warn("Could not read connected accounts for skill guidance");
    return null;
  }
}

export function connectorGuidance(
  providers: string[],
  accounts: (Pick<ConnectionAccount, "provider" | "status"> & { sharedBy?: string | null })[] | null | undefined,
  externalOnly = false,
): string {
  if (!accounts) return "";
  const messages: string[] = [];
  for (const provider of providers) {
    // Only its owner can reconnect an account a teammate shares, so until then this person needs one of their own.
    const matches = accounts.filter((account) => account.provider === provider && (account.status === "active" || !account.sharedBy));
    if (matches.some(({ status }) => status === "active")) continue;
    const route = preferredPlatform(provider);
    if (externalOnly) {
      messages.push(
        route.source === "ads" || route.source === "social"
          ? `This skill uses ${provider}, which is not available in external Slack channels.`
          : `This skill needs ${provider}, which is not enabled for external Slack channels.`,
      );
      continue;
    }
    if (matches.some(({ status }) => status === "reconnecting")) messages.push("Finish reconnecting " + provider + " in Integrations.");
    else if (matches.length) messages.push(provider + " authorization expired. integration_connect, when available, sends the user a link to reconnect it.");
    else if (route.source === "ads") messages.push(`This skill can use ${provider}. Check connected ad accounts with integration_search (source "ads") first; if none is connected and no files were provided, state which platform to connect and use integration_connect when available.`);
    else if (route.source === "social") messages.push(`This skill can use ${provider}. Check connected social accounts with integration_search (source "social") first; if none is connected and no files were provided, state which platform to connect and use integration_connect when available.`);
    else messages.push("This skill needs " + provider + ". integration_connect, when available, sends the user a link to add it.");
  }
  return messages.length ? "\n\n" + messages.join("\n") : "";
}

type SkillIndex = Array<{
  name: string;
  description: string;
  content: string;
  archive?: string;
  files: Array<{ path: string; etag?: string; entry?: string }>;
}>;

async function readSkillIndex(
  fs: ObjectFileSystem,
  blobs: BlobStore,
  archives: ReturnType<typeof pluginArchives>,
  orgId: string,
  userId: string | null,
  personalOnly: boolean,
  externalOnly: boolean,
  department: boolean,
): Promise<SkillIndex> {
  let accounts: ConnectionAccount[] | null | undefined;
  const skills: SkillIndex = [];
  async function add(skill: Extract<ReturnType<typeof validateSkillFile>, { ok: true }>, name: string,
    files: SkillIndex[number]["files"], archive?: string) {
    if (skill.connectors.length && accounts === undefined) accounts = await skillConnectionAccounts(orgId, userId, personalOnly, externalOnly, department);
    skills.push({
      name, description: skill.description,
      content: skill.body + requiredToolGuidance(skill.allowedTools) + connectorGuidance(skill.connectors, accounts, externalOnly),
      files, ...(archive && { archive }),
    });
  }
  for (const folder of await listSkillFolders(fs, { includeEtags: true })) {
    if (!folder.valid || !folder.enabled) continue;
    try {
      const manifest = folder.files.find((file) => file.path === SKILL_FILE)!;
      const bytes = await fs.readListedFile(`${SKILLS_DIR}/${folder.name}/${SKILL_FILE}`, manifest.etag);
      if (!bytes) continue;
      const skill = validateSkillFile(Buffer.from(bytes).toString("utf8"), folder.name);
      if (!skill.ok) continue;
      await add(skill, skill.name, folder.files.filter(file => file.path !== SKILL_FILE).map(({ path, etag }) => ({ path, etag })));
    } catch (error) {
      if (!(error instanceof Error && /^(ENOENT|ENOTDIR)/.test(error.message))) throw error;
    }
  }
  for (const { key, path, name, command } of await enabledPluginSkills(blobs.objects(), orgId)) {
    const entries = await archives(key);
    const bytes = entries.get(path);
    if (!bytes) continue;
    const skill = validateSkillFile(Buffer.from(bytes).toString("utf8"), name);
    if (!skill.ok) continue;
    const { body, files } = pluginAssets(entries, path, skill.body);
    await add({ ...skill, body }, command, files, key);
  }
  return skills;
}

type MemoizeIndex = (load: () => Promise<SkillIndex | null>) => Promise<SkillIndex | null>;

export async function teamSkillPackages(
  blobs: BlobStore,
  orgId: string,
  userId: string | null = null,
  memoize?: MemoizeIndex,
  personalOnly = false,
  externalOnly = false,
  department = false,
) {
  const fs = new ObjectFileSystem({ blobs, scope: { kind: "org", organizationId: orgId } });
  const archives = pluginArchives(blobs.objects());
  const read = () => readSkillIndex(fs, blobs, archives, orgId, userId, personalOnly, externalOnly, department);
  let fresh: SkillIndex | undefined;
  const index = memoize && await memoize(async () => {
    fresh = await read();
    // Very large indexes stay outside Eve's 1 MB serialized memo, just like file bytes.
    return Buffer.byteLength(JSON.stringify(fresh)) < 256 * 1024 ? fresh : null;
  });
  const skills = [];
  for (const { files, archive, ...skill } of index ?? fresh ?? await read()) {
    try {
      const entries = archive ? await archives(archive) : null;
      const assets = await Promise.all(files.map(async ({ path, etag, entry }) => {
        if (entry) return [path, entries?.get(entry) ?? null] as const;
        const bytes = await fs.readListedFile(`${SKILLS_DIR}/${skill.name}/${path}`, etag);
        return [path, bytes] as const;
      }));
      const present = assets.filter((entry): entry is readonly [string, Uint8Array] => entry[1] !== null);
      if (present.length === assets.length) skills.push({ ...skill, files: Object.fromEntries(present) });
    } catch (error) {
      if (!(error instanceof Error && /^(ENOENT|ENOTDIR)/.test(error.message))) throw error;
    }
  }
  return skills;
}
