import { turnChatAudience } from "../lib/chat-audience";
import { defineDynamic, defineSkill } from "eve/skills";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { departmentAccountsAllowed } from "../lib/connector-accounts";
import { sessionIdentity } from "../lib/identity";
import { isSlackGuest } from "../lib/tool-support";
import { teamSkillPackages } from "../lib/team-skills";

export default defineDynamic(async (ctx) => {
  const current = ctx.session.auth.current;
  if (!current?.attributes.orgId || !ctx.turn) return null;
  const { audience, teamAllowed, personalAccountsOnly } = await turnChatAudience(ctx);
  if (!teamAllowed || isSlackGuest(ctx.session.auth)) return null;
  const externalOnly = audience === "external";
  const { orgId, userId: memberUserId } = sessionIdentity({ current });
  const userId = !externalOnly && (audience === "direct" || personalAccountsOnly) ? memberUserId : null;
  const turnId = ctx.turn.id;
  const skills = await teamSkillPackages(workspaceBlobStore(), orgId, userId,
    (load) => ctx.memo([orgId, userId, externalOnly, Boolean(personalAccountsOnly), turnId], load),
    Boolean(personalAccountsOnly), externalOnly, departmentAccountsAllowed(ctx.session.auth, audience));
  return Object.fromEntries(skills.map(({ name, ...skill }) => [name, defineSkill(skill)]));
});
