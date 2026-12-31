import { isBuiltinSkillName, isPluginSkillName, recordSkillRead } from "@waka/db";
import { call, calls, deliveries } from "eve/events";
import { defineHook } from "eve/hooks";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { managedSkillNames } from "../../lib/api/managed-skills";
import { availableSkills, hasSkillCommandInstruction } from "../lib/skill-command";
import { memberScope } from "../lib/tool-support";

export default defineHook({
  events: {
    async "call.settled"({ data }, ctx) {
      if (data.outcome !== "completed") return;
      const skill = call(ctx.view, data.callId);
      if (skill?.kind !== "skill" || !skill.turnId) return;
      const actor = memberScope(ctx.session.auth);
      if (!actor) return;
      const loaded = calls(ctx.view, { kind: "skill", name: skill.name, turnId: skill.turnId });
      if (loaded.some(other => other.callId !== skill.callId && other.outcome === "completed")) return;
      // A team package can shadow a managed package with the same name.
      const source = isBuiltinSkillName(skill.name) ? "builtin" : isPluginSkillName(skill.name) ? "plugin" : managedSkillNames.includes(skill.name) ? "managed_or_team" : "team";
      const incoming = deliveries(ctx.view, { turnId: skill.turnId });
      const requested = incoming.some(({ parts }) => parts?.[0]?.kind === "text" && hasSkillCommandInstruction(parts[0].text, skill.name));
      const invocation = requested ? "command_instruction" : incoming.some(({ parts }) => parts?.length) ? "other" : "unknown";
      captureProductEvent("waka_skill_used", {
        userId: actor.userId, orgId: actor.orgId, source: "agent",
        key: JSON.stringify([ctx.session.id, skill.turnId, skill.callId]),
        at: skill.endedAt ? new Date(skill.endedAt) : undefined,
      }, { source_kind: source, invocation_mode: invocation });
      if (source === "builtin") return;
      try {
        const blobs = workspaceBlobStore();
        if (source === "team" || source === "plugin" || (await availableSkills(actor.orgId, blobs)).team.includes(skill.name)) {
          await recordSkillRead(blobs.objects(), actor.orgId, skill.name, new Date());
        }
      } catch {
        // A missing counter must never interrupt a successful skill load.
      }
    },
  },
});
