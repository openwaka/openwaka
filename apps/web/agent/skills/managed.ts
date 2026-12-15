import { chatAudience } from "../lib/chat-audience";
import { listConnectionAccounts } from "@waka/db";
import { defineDynamic, defineSkill } from "eve/skills";
import { availableSkills } from "../lib/skill-command";
import { managedPackage } from "../../lib/api/managed-skills";
import { sessionIdentity } from "../lib/identity";
import { connectorGuidance, requiredToolGuidance } from "../lib/team-skills";

export default defineDynamic(async (ctx) => {
  if (!ctx.session.auth.current?.attributes.orgId || !ctx.turn) return null;
  const { audience, teamAllowed } = await chatAudience(ctx.session.auth, ctx.turn);
  const includeTeam = teamAllowed;
  const { orgId, userId: memberUserId } = sessionIdentity({ current: ctx.session.auth.current });
  const userId = audience === "direct" ? memberUserId : null;
  const available = await ctx.memo([orgId, userId, includeTeam, ctx.turn.id], async () => {
    const { managed } = await availableSkills(orgId, undefined, includeTeam);
    const packages = managed.map(name => managedPackage(name)!);
    const accounts = includeTeam && packages.some((pkg) => pkg.connectors.length) ? await listConnectionAccounts(orgId, undefined, userId) : [];
    return packages.map((pkg) => ({ name: pkg.name, guidance: includeTeam ? connectorGuidance(pkg.connectors, accounts) : "" }));
  });
  return Object.fromEntries(available.map(({ name, guidance }) => {
    const pkg = managedPackage(name)!;
    const files = Object.fromEntries(Object.entries(pkg.files).filter(([path]) => path !== "SKILL.md").map(([path, raw]) => [path, Buffer.from(raw, "base64")]));
    return [name, defineSkill({ description: pkg.description, content: pkg.body + requiredToolGuidance(pkg.allowedTools) + guidance, files })];
  }));
});
