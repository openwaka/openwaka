import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { rememberPreference } from "../../lib/api/personal-skill";
import { chatAudience, turnVerifiedInteractiveChat, verifiedInteractiveChat } from "../lib/chat-audience";
import { parseToolInput } from "../lib/tool-support";

const inputSchema = z.object({ preference: z.string().trim().min(1).max(1000) }).strict();

const update = defineTool({
  availableInSubagents: false,
  description: "Save one new lasting preference or recurring decision from the current sender in their personal context in this one-on-one chat.",
  inputSchema,
  async execute(value, ctx) {
    const { preference } = parseToolInput(inputSchema, value);
    const actor = await verifiedInteractiveChat(ctx.session, ctx.session.turn?.id, () => chatAudience(ctx.session.auth));
    if (!actor || actor.sharedRoom) throw new Error("Personal preferences require a verified direct chat.");
    if (await rememberPreference(actor, workspaceBlobStore(), preference)) {
      captureProductEvent("waka_skill_state_changed", {
        orgId: actor.organizationId, userId: actor.userId, source: "agent", key: ctx.session.id + ":" + ctx.callId,
      }, { source_kind: "personal", action: "save" });
    }
    return { saved: true };
  },
});

export default defineDynamic(async ctx => {
  if (!ctx.turn) return null;
  const actor = await turnVerifiedInteractiveChat(ctx);
  if (!actor || actor.sharedRoom) return null;
  return { update_personal_skill: update };
});
