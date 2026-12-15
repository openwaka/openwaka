import { chatAudience } from "../lib/chat-audience";
import { defineDynamic, defineSkill } from "eve/skills";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { sessionIdentity } from "../lib/identity";
import { teamSkillPackages } from "../lib/team-skills";

export default defineDynamic(async (ctx) => {
  const current = ctx.session.auth.current;
  if (!current?.attributes.orgId || !ctx.turn) return null;
  const { audience, teamAllowed } = await chatAudience(ctx.session.auth, ctx.turn);
  if (!teamAllowed) return null;
  const { orgId, userId: memberUserId } = sessionIdentity({ current });
  const userId = audience === "direct" ? memberUserId : null;
  const turnId = ctx.turn.id;
  const skills = await teamSkillPackages(workspaceBlobStore(), orgId, userId,
    (load) => ctx.memo([orgId, userId, turnId], load));
  return Object.fromEntries(skills.map(({ name, ...skill }) => [name, defineSkill(skill)]));
});
