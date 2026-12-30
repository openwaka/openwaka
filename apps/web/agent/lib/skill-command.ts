import { BUILTIN_SKILL_NAMES, isPluginSkillName, isSkillName, listSkillFolders, ObjectFileSystem, type BlobStore } from "@waka/db";
import type { MessageContent } from "eve/channels";

import { enabledPluginSkills } from "./plugin-skills";
import { sitesEnabledForOrg } from "../../lib/api/site-hosting";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { disabledManagedSkills, managedSkillNames } from "../../lib/api/managed-skills";

export async function availableSkills(orgId: string, blobs: BlobStore = workspaceBlobStore(), includeTeam = true) {
  const fs = new ObjectFileSystem({ blobs, scope: { kind: "org", organizationId: orgId } });
  const [folders, disabled, sitesAllowed, plugins] = await Promise.all([
    includeTeam ? listSkillFolders(fs) : [],
    disabledManagedSkills(blobs.objects(), orgId),
    includeTeam ? sitesEnabledForOrg(orgId) : false,
    includeTeam ? enabledPluginSkills(blobs.objects(), orgId) : [],
  ]);
  const team = folders.filter(folder => folder.valid && folder.enabled).map(folder => folder.name)
    .concat(plugins.map(skill => skill.command)).sort();
  const managed = managedSkillNames.filter(name => !disabled.includes(name) && !team.includes(name)).sort();
  const builtin = BUILTIN_SKILL_NAMES.filter(name => name !== "site-with-login" || sitesAllowed);
  return { builtin, managed, team };
}

export async function availableSkillNames(orgId: string, blobs?: BlobStore, includeTeam = true) {
  const { builtin, managed, team } = await availableSkills(orgId, blobs, includeTeam);
  return [...new Set([...builtin, ...managed, ...team])].sort();
}

export async function slackSkillNames(orgId: string, room: { teamAllowed: boolean; audience: string }, guest: boolean, blobs?: BlobStore) {
  const names = await availableSkillNames(orgId, blobs, room.teamAllowed && !guest);
  return names.filter(name => !(guest && name === "brand-kit") && !(room.audience === "external" && name === "site-with-login"));
}

export function webSkillCommands(names: string[], role?: string) {
  const usage = isOrgAdminRole(role);
  return { names: usage ? ["usage", ...names.filter(name => name !== "usage")] : names, usage };
}

// Eve includes verified bot identity, thread metadata and possibly earlier thread messages.
// Limit matching to the current message's content and retain the rest of Eve's envelope.
function slackBody(text: string) {
  const current = text.lastIndexOf("<slack_message>\n");
  if (current < 0 || !text.endsWith("\n</content>\n</slack_message>")) return null;
  const start = text.indexOf("\n<content>\n", current);
  if (start < 0) return null;
  const bot = /\n<bot>\nid: ([A-Z0-9_]+)\n/.exec(text.slice(current, start))?.[1];
  const bodyStart = start + "\n<content>\n".length;
  const bodyEnd = text.length - "\n</content>\n</slack_message>".length;
  // Slack may leave the "@Waka" that slackSkillText puts on the clipboard as plain text.
  const mention = /^(?:<@([A-Z0-9_]+)(?:\|[^>\n]+)?>|@Waka)\s+/.exec(text.slice(bodyStart, bodyEnd));
  if (!mention || (mention[1] && mention[1] !== bot)) return null;
  return { prefix: text.slice(0, bodyStart), body: text.slice(bodyStart + mention[0].length, bodyEnd), suffix: text.slice(bodyEnd) };
}

const loadInstruction = (name: string) => `First load the "${name}" skill with eve__skill and follow its instructions for this request.`;
const usageInstruction = "Call usage_balance first. Summarize the workspace credit balance and recent usage in credits only. Never convert credits to money. If unmetered or unavailable, say so. Use the following text only to focus this summary.";

/** What the person typed, from a message in which applySkillCommand replaced the command. */
export function typedCommand(text: string) {
  const name = text.startsWith(usageInstruction) ? "usage" : /^First load the "([^"]+)" skill /.exec(text)?.[1];
  const instruction = name && (name === "usage" ? usageInstruction : loadInstruction(name));
  return instruction && text.startsWith(instruction) ? `/${name} ${text.slice(instruction.length).trim()}`.trim() : text;
}

/** Match only the generated command instruction in the current delivery, including Slack's current content envelope. */
export function hasSkillCommandInstruction(text: string, name: string) {
  const current = text.lastIndexOf("<slack_message>\n");
  const start = current < 0 ? -1 : text.indexOf("\n<content>\n", current);
  const body = start < 0 ? text : text.slice(start + "\n<content>\n".length).replace(/\n<\/content>\n<\/slack_message>$/, "");
  const instruction = loadInstruction(name);
  return body === instruction || body.startsWith(instruction + "\n\n");
}

export async function applySkillCommand(
  message: MessageContent,
  orgId: unknown,
  platform: "web" | "whatsapp" | "telegram" | "slack" | "imessage",
  namesForOrg = availableSkillNames,
  role?: string,
): Promise<MessageContent> {
  const first = typeof message === "string" ? { type: "text", text: message } as const : message[0];
  if (typeof orgId !== "string" || first?.type !== "text") return message;
  const parts = platform === "slack" ? slackBody(first.text) : { prefix: "", body: first.text, suffix: "" };
  if (!parts) return message;
  const match = /^\/([^\s]+)(?:\s+|$)/.exec(parts.body);
  const name = match?.[1];
  if (!name || (!isSkillName(name) && !isPluginSkillName(name))) return message;
  const usage = platform === "web" && name === "usage" && isOrgAdminRole(role);
  if (!usage && !(await namesForOrg(orgId)).includes(name)) return message;
  const request = parts.body.slice(match[0].length);
  const instruction = usage
    ? usageInstruction
    : loadInstruction(name);
  const text = parts.prefix + instruction + (request ? "\n\n" + request : "") + parts.suffix;
  return typeof message === "string" ? text : [{ type: "text", text }, ...message.slice(1)];
}
