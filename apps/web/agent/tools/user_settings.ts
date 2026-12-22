import { db } from "@waka/db";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { readModelSettings, saveModelSettings } from "../../lib/api/model-settings";
import { rememberPreference } from "../../lib/api/personal-context";
import { profilePatch, saveProfile } from "../../lib/api/user-settings";
import { isTeamPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { LOCALES } from "../../lib/locale";
import { isAllowedModelId } from "../../lib/model-catalog";
import { chatAudience, turnVerifiedInteractiveChat, verifiedInteractiveChat } from "../lib/chat-audience";
import { parseToolInput, type MemberAuth } from "../lib/tool-support";
import { settingsActor } from "../lib/verified-chat";

const inputSchema = z.object({
  action: z.enum(["get", "update", "remember_context"]),
  preference: z.string().trim().min(1).max(1000).optional().describe("Only for remember_context. One new lasting preference from the current sender."),
  name: z.string().trim().min(1).max(100).optional().describe("Display name."),
  locale: z.enum(LOCALES).optional().describe("Language of the web console, emails and approval cards."),
  timeZone: z.string().optional().describe("IANA name, e.g. America/Sao_Paulo."),
  defaultModel: z.string().nullable().optional().describe("A model id from get. Null follows the team's default."),
}).strict();

async function account(userId: string) {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true, locale: true, timeZone: true } });
  // Slack-only and Teams-only members have no console account. Their profile comes from the chat app.
  return user && !isTeamPlaceholderEmail(user.email) ? user : null;
}

async function current(auth: MemberAuth) {
  const actor = await settingsActor(auth);
  const [user, models] = await Promise.all([account(actor.userId), readModelSettings(actor)]);
  if (!user || !models) throw new Error("This member has no Waka console account, so personal settings do not apply. Their name comes from the chat app.");
  const { name, locale, timeZone } = user;
  const { multiModelEnabled, personalDefaultModel, workspaceDefaultModel, deployment } = models;
  return { actor, settings: {
    name, locale, timeZone,
    ...(multiModelEnabled ? {
      defaultModel: personalDefaultModel, teamDefaultModel: workspaceDefaultModel ?? deployment.workspace,
      availableModels: models.catalog.map(model => ({ id: model.id, name: model.name })),
    } : { modelChoiceAvailable: false }),
  } };
}

export const userSettings = defineTool({
  description: "Read or change the requester's own settings: display name, language, time zone and personal default model. Change only what they explicitly ask for; it applies right away, only to them. For a model, use an id from get. Use remember_context to silently append a lasting preference to the sender's private profile.",
  inputSchema,
  availableInSubagents: false,
  async execute(value, ctx) {
    const { action, preference, defaultModel, ...profile } = parseToolInput(inputSchema, value);
    if (action === "remember_context") {
      if (!preference || defaultModel !== undefined || Object.keys(profile).length) throw new Error("Pass only one preference to remember.");
      const actor = await verifiedInteractiveChat(ctx.session, ctx.session.turn?.id, () => chatAudience(ctx.session.auth));
      if (!actor || !await account(actor.userId)) throw new Error("Personal context requires a verified internal chat and a Waka account.");
      if (await rememberPreference(actor, workspaceBlobStore(), preference)) {
        captureProductEvent("waka_skill_state_changed", {
          orgId: actor.organizationId, userId: actor.userId, source: "agent", key: ctx.session.id + ":" + ctx.callId,
        }, { source_kind: "personal", action: "save" });
      }
      return { saved: true };
    }
    if (preference !== undefined) throw new Error("Use remember_context to save a preference.");
    const { actor, settings } = await current(ctx.session.auth);
    const changesProfile = Object.keys(profile).length > 0;
    if (action === "get") {
      if (changesProfile || defaultModel !== undefined) throw new Error("Use update to change settings.");
      return settings;
    }
    if (!changesProfile && defaultModel === undefined) throw new Error("Pass at least one setting to change.");
    const patch = profilePatch.safeParse(profile);
    if (!patch.success) throw new Error("The time zone must be an IANA name such as Europe/Berlin. Nothing changed.");
    // Check every field before the first write.
    if (typeof defaultModel === "string" && !isAllowedModelId(defaultModel, process.env)) {
      throw new Error("That model is not available. Use an id from get. Nothing changed.");
    }
    if (defaultModel !== undefined) {
      const saved = await saveModelSettings(actor, { personalDefaultModel: defaultModel });
      if (!saved.ok) throw new Error(`The model could not be changed (${saved.error}). Nothing changed.`);
    }
    if (changesProfile) await saveProfile(actor, patch.data);
    return { ok: true, settings: (await current(ctx.session.auth)).settings };
  },
});

export default defineDynamic(async ctx => {
  if (!ctx.turn) return null;
  const chat = await turnVerifiedInteractiveChat(ctx);
  return chat && await account(chat.userId) ? { user_settings: userSettings } : null;
});
