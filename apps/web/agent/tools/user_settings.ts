import { db, jobOfThread, memberPhotoUrl } from "@waka/db";
import type { JobChange } from "@waka/protocol/api";
import { defineDynamic, defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { readModelSettings, saveModelSettings } from "../../lib/api/model-settings";
import { readMemberDepartment, saveMemberDepartment } from "../../lib/api/member-department";
import { rememberPreference } from "../../lib/api/personal-context";
import { normalizeMemberPhoto, saveMemberPhoto } from "../../lib/api/member-photo";
import { AVATAR_INPUT_MAX_BYTES } from "../../lib/avatar-upload";
import { listDevices, signOutDevice, signOutOtherDevices } from "../../lib/api/devices";
import { changeJob, getJob } from "../../lib/api/jobs-api";
import { profilePatch, saveProfile } from "../../lib/api/user-settings";
import { isTeamPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { listBrowserSignIns, removeBrowserSignIn } from "../../lib/browser-sign-in";
import { DEPARTMENTS } from "../../lib/departments";
import { deviceName } from "../../lib/device-name";
import { emailChannelConfigured } from "../../lib/email-channel-config";
import { isTaskSummaryEnabled } from "../../lib/feature-flags";
import { isSummaryOptedOut, setSummaryOptOut } from "../../lib/task-summaries";
import { LOCALES } from "../../lib/locale";
import { PAID_MODEL_MESSAGE } from "../../lib/model-access";
import { isAllowedModelId } from "../../lib/model-catalog";
import { automatedTurn, chatAudience, turnVerifiedInteractiveChat, verifiedInteractiveChat } from "../lib/chat-audience";
import { deleteDefaultEmailOrg, listEmailMemberOrgs, readDefaultEmailOrg, saveDefaultEmailOrg } from "../lib/email-auth";
import { parseToolInput, type MemberAuth } from "../lib/tool-support";
import { settingsActor, verifiedChat } from "../lib/verified-chat";
import { resolveChatFile, workspaceUpload } from "../lib/whatsapp-files";
import { workspaceDirectory } from "../lib/workspace";

const inputSchema = z.object({
  action: z.enum(["get", "update", "remember_context", "remove_signed_in_website", "sign_out_device", "sign_out_other_devices", "change_conversation"]),
  replace: z.string().regex(/^[a-f0-9]{16}$/).optional().describe("Only for remember_context. For an explicit change copy the old line's bracketed reference without brackets. Never pass its text."),
  preference: z.string().trim().min(1).max(1000).optional().describe("Only for remember_context. One new lasting preference from the current sender."),
  name: z.string().trim().min(1).max(100).optional().describe("Display name."),
  picture: z.string().min(1).nullable().optional().describe("update only: workspace path of the requester's PNG, JPEG, WebP or GIF picture (up to 10 MB). Center-cropped to a small square, visible to teammates in Setall. Null removes it. Does not change their chat app picture."),
  locale: z.enum(LOCALES).optional().describe("Language of the web console, emails and approval cards."),
  taskSummaries: z.boolean().optional().describe("Only if get returns taskSummaries in a one-to-one chat, turn weekly automation summaries on or off for your account. This does not pause tasks."),
  timeZone: z.string().optional().describe("IANA name, e.g. America/Sao_Paulo."),
  defaultModel: z.string().nullable().optional().describe("A model id from get. Null follows the team's default."),
  department: z.enum(DEPARTMENTS).nullable().optional().describe("update only, in a one-to-one chat: your department in this team. Null clears it. A new one no longer opens the accounts shared with the earlier one, and opens those shared with it only once a team admin confirms it on the Members page. departmentWaiting in the result says whether that is still open."),
  defaultEmailOrg: z.string().trim().min(1).nullable().optional().describe("update only, in a one-to-one chat: a team id from emailTeams in get for incoming email tasks. Null resets to the default."),
  website: z.string().trim().min(1).optional().describe("Only for remove_signed_in_website. A website from signedInWebsites in get."),
  device: z.string().min(1).optional().describe("Only for sign_out_device. An id from signedInDevices in get."),
  conversation: z.strictObject({ title: z.string().describe("Up to 80 characters."), pinned: z.boolean(), archived: z.boolean() }).partial().optional()
    .describe("Only for change_conversation. Pass only what changes."),
}).strict();

export async function account(userId: string) {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true, locale: true, timeZone: true, image: true } });
  // Slack-only and Teams-only members have no console account. Their profile comes from the chat app.
  return user && !isTeamPlaceholderEmail(user.email) ? user : null;
}

/** The websites Waka stays signed in to for this person, also while the cloud browser is off. Null in a chat with others. */
async function signedInWebsites(auth: MemberAuth) {
  const chat = await verifiedChat(auth);
  return chat && !chat.sharedRoom ? listBrowserSignIns(chat) : null;
}

/** The device a web chat's message came from. Null in a chat app, where none of the person's Waka sign-ins is in use. */
function deviceInUse(auth: MemberAuth) {
  const id = auth.current?.attributes.webDeviceId;
  return typeof id === "string" ? id : null;
}

/** Where they are signed in to Waka. A session's time is written at most once a day, so the last use is only known that closely. */
async function signedInDevices(auth: MemberAuth, userId: string) {
  const dayAgo = Date.now() - 24 * 60 * 60_000;
  return (await listDevices(userId, deviceInUse(auth))).map(({ id, current, signedInAt, activeAt, ...kind }) => ({
    id, device: deviceName(kind), signedInAt,
    ...(current ? { inUseNow: true } : { lastActive: Date.parse(activeAt) > dayAgo ? "in the last 24 hours" : `around ${activeAt.slice(0, 10)}` }),
  }));
}

export const NOT_A_CONVERSATION = "Only a separate conversation in Setall's web chat can be renamed, pinned or archived, from inside it. This is the main chat, a goal or a chat in another app. Nothing changed.";

/** Rename, pin or archive the web conversation that this message is in. */
async function changeConversation(session: ToolContext["session"], change: JobChange) {
  const here = jobOfThread(session.auth.current?.attributes.webThreadId), actor = here && await settingsActor(session.auth);
  if (!here || here.memberId !== actor?.memberId) throw new Error(NOT_A_CONVERSATION);
  // Only what they read as the title until now lets them take a new one back.
  const before = change.title === undefined ? null : await getJob(actor, here.jobId);
  const changed = await changeJob(actor, here.jobId, change, { sessionId: session.id, turnId: session.turn.id });
  if (!changed.ok) throw new Error(changed.error === "not_found" ? NOT_A_CONVERSATION : "Pass a title that is not empty, pinned or archived. Nothing changed.");
  const { title, pinnedAt, archivedAt } = changed.job;
  return {
    title, pinned: pinnedAt !== null, archived: archivedAt !== null, ...(before && { previousTitle: before.title }),
    ...(change.archived && { note: archivedAt ? "It comes back to their list when Setall next writes here." : "A question waits for them here, so it stays in their list until they answer." }),
  };
}

async function emailTeamSettings(userId: string) {
  if (!emailChannelConfigured()) return null;
  const eligible = await listEmailMemberOrgs(userId);
  if (eligible.length <= 1) return null;
  return {
    defaultEmailOrg: await readDefaultEmailOrg(userId),
    emailTeams: eligible.map(({ orgId, orgName }) => ({ id: orgId, name: orgName })),
  };
}

async function current(auth: MemberAuth) {
  const actor = await settingsActor(auth);
  const [user, models, websites, emailTeams] = await Promise.all([
    account(actor.userId), readModelSettings(actor), signedInWebsites(auth),
    actor.sharedRoom ? null : emailTeamSettings(actor.userId),
  ]);
  if (!user || !models) throw new Error("This member has no Setall console account, so personal settings do not apply. Their name comes from the chat app.");
  const { name, locale, timeZone } = user;
  const { multiModelEnabled, personalDefaultModel, workspaceDefaultModel, deployment } = models;
  return { actor, settings: {
    name, locale, timeZone, hasPicture: memberPhotoUrl(actor.userId, user.image) !== null,
    ...(!actor.sharedRoom && await isTaskSummaryEnabled(actor.organizationId) && { taskSummaries: !await isSummaryOptedOut(actor.userId) }),
    ...(!actor.sharedRoom && await readMemberDepartment(actor)),
    ...(emailTeams ?? {}),
    ...(multiModelEnabled ? {
      defaultModel: personalDefaultModel, teamDefaultModel: workspaceDefaultModel ?? deployment.workspace,
      ...(models.paidModelsLocked && { modelRestriction: PAID_MODEL_MESSAGE }),
      availableModels: models.catalog.map(model => ({ id: model.id, name: model.name })),
    } : { modelChoiceAvailable: false }),
    ...(websites && { signedInWebsites: websites.map(({ site }) => site) }),
  } };
}

export const userSettings = defineTool({
  description: "Read or change the requester's own settings: display name, profile picture, language, time zone, personal default model and, in a one-to-one chat, weekly automation summaries when available, department in this team and default email team (when several of their teams have email). Change only what they explicitly ask for; it applies right away. Unlike the other settings tools, it takes no `language` field: locale is the interface language. For a model, use an id from get. Use remember_context for the sender's own lasting preferences. Use replace when changing one. "
    + "Use remove_signed_in_website when they no longer want to stay signed in to a website in Setall's browser. "
    + "In a one-to-one chat, get also lists the devices they are signed in to Setall on. sign_out_device signs out one of them, such as a lost phone, and sign_out_other_devices all but the one they use now. "
    + "change_conversation renames, pins or archives the web conversation they are writing in, or undoes that (false). It reaches no other chat and deletes nothing.",
  inputSchema,
  availableInSubagents: false,
  async execute(value, ctx) {
    const { action, preference, replace, defaultModel, website, picture, department, defaultEmailOrg, device, taskSummaries, conversation, ...profile } = parseToolInput(inputSchema, value);
    if (automatedTurn(ctx.session.auth)) throw new Error("Personal settings can only be used when the member asks, in a verified internal chat.");
    if (replace !== undefined && action !== "remember_context") throw new Error("Use remember_context to replace a preference.");
    if (department !== undefined && action !== "update") throw new Error("Use update to change your department.");
    if (defaultEmailOrg !== undefined && action !== "update") throw new Error("Use update to change your default email team.");
    if (taskSummaries !== undefined && action !== "update") throw new Error("Use update to change weekly summaries.");
    if (picture !== undefined && action !== "update") throw new Error("Use update to change your picture.");
    if (action === "change_conversation") {
      const others = [preference, defaultModel, website, device, ...Object.values(profile)];
      if (!conversation || others.some(other => other !== undefined)) throw new Error("Pass only conversation, with what changes.");
      return changeConversation(ctx.session, conversation);
    }
    if (conversation !== undefined) throw new Error("Use change_conversation to rename, pin or archive this conversation.");
    if (action === "remove_signed_in_website") {
      if (!website || preference !== undefined || defaultModel !== undefined || Object.keys(profile).length) throw new Error("Pass only one website to remove.");
      const actor = await settingsActor(ctx.session.auth);
      const found = (await signedInWebsites(ctx.session.auth))?.find(({ site }) => site === website.toLowerCase());
      if (!found || !await removeBrowserSignIn(actor, found.id)) {
        throw new Error("Setall is not signed in to that website for them. In their one-to-one chat, get lists the websites it is.");
      }
      captureProductEvent("waka_browser_sign_in_changed", {
        orgId: actor.organizationId, userId: actor.userId, source: "agent", key: ctx.session.id + ":" + ctx.callId,
      }, { action: "removed" });
      return { removed: found.site, note: "Setall's copy is deleted. To end the session at the website too, they sign out there." };
    }
    if (website !== undefined) throw new Error("Use remove_signed_in_website to remove a website.");
    if (action === "sign_out_device" || action === "sign_out_other_devices") {
      if ((action === "sign_out_device") !== (device !== undefined) || preference !== undefined || defaultModel !== undefined || Object.keys(profile).length) {
        throw new Error("Pass only the device for sign_out_device, and nothing for sign_out_other_devices.");
      }
      const { auth } = ctx.session, inUse = deviceInUse(auth), actor = await settingsActor(auth);
      if (actor.sharedRoom) throw new Error("Sign out devices in a one-to-one chat or Profile.");
      const by = { userId: actor.userId, source: "agent" as const, key: ctx.session.id + ":" + ctx.callId };
      const note = "A signed-out device asks to sign in the next time it is used. Chat apps such as Slack stay connected.";
      if (device !== undefined) {
        if (device === inUse) throw new Error("They are using that device now. To sign out there, they use Sign out in Profile.");
        if (!await signOutDevice(by, device, inUse)) throw new Error("They are not signed in on that device, or no longer. get lists the devices they are signed in on.");
        return { signedOut: 1, note };
      }
      // A message kept for later can name a device that has signed out since. The one in use now would then go with the others.
      if (auth.current?.authenticator === "waka-web" && !(await listDevices(actor.userId, inUse)).some(({ current }) => current)) {
        throw new Error("This chat cannot tell which device they are using now. They can sign out the others in Profile.");
      }
      return { signedOut: await signOutOtherDevices(by, inUse), note };
    }
    if (device !== undefined) throw new Error("Use sign_out_device to sign out a device.");
    if (action === "remember_context") {
      if (ctx.session.auth.current?.attributes.webAudience) throw new Error("Save private notes in a one-to-one chat.");
      if (!preference || defaultModel !== undefined || Object.keys(profile).length) throw new Error("Pass only one preference to remember.");
      const actor = await verifiedInteractiveChat(ctx.session, ctx.session.turn?.id, () => chatAudience(ctx.session.auth));
      if (!actor || !await account(actor.userId)) throw new Error("Personal context requires a verified internal chat and a Setall account.");
      if (await rememberPreference(actor, workspaceBlobStore(), preference, replace)) {
        captureProductEvent("waka_skill_state_changed", {
          orgId: actor.organizationId, userId: actor.userId, source: "agent", key: ctx.session.id + ":" + ctx.callId,
        }, { source_kind: "personal", action: "save" });
      }
      return { saved: true };
    }
    if (preference !== undefined) throw new Error("Use remember_context to save a preference.");
    const { actor, settings } = await current(ctx.session.auth);
    if (department !== undefined && actor.sharedRoom) throw new Error("Change your department in a one-to-one chat or Profile.");
    if (defaultEmailOrg !== undefined && actor.sharedRoom) throw new Error("Change your default email team in a one-to-one chat or Chat apps.");
    if (taskSummaries !== undefined && actor.sharedRoom) throw new Error("Change weekly summaries in a one-to-one chat or Account.");
    if (taskSummaries !== undefined && !("taskSummaries" in settings)) throw new Error("Weekly automation summaries are not available.");
    const changesProfile = Object.keys(profile).length > 0;
    if (action === "get") {
      if (changesProfile || defaultModel !== undefined) throw new Error("Use update to change settings.");
      return { ...settings, ...(!actor.sharedRoom && { signedInDevices: await signedInDevices(ctx.session.auth, actor.userId) }) };
    }
    if (!changesProfile && taskSummaries === undefined && defaultModel === undefined && picture === undefined && department === undefined && defaultEmailOrg === undefined) {
      throw new Error("Pass at least one setting to change.");
    }
    const patch = profilePatch.safeParse(profile);
    if (!patch.success) throw new Error("The time zone must be an IANA name such as Europe/Berlin. Nothing changed.");
    // Check every field before the first write.
    if (typeof defaultModel === "string" && !isAllowedModelId(defaultModel, process.env)) {
      throw new Error("That model is not available. Use an id from get. Nothing changed.");
    }
    if (defaultEmailOrg !== undefined) {
      if (!emailChannelConfigured()) throw new Error("Email is not enabled for this deployment. Nothing changed.");
      if (typeof defaultEmailOrg === "string") {
        const eligible = await listEmailMemberOrgs(actor.userId);
        if (!eligible.some(org => org.orgId === defaultEmailOrg)) {
          throw new Error("That team is not available for email. Use an id from emailTeams in get. Nothing changed.");
        }
      }
    }
    let image: string | null | undefined;
    if (picture === null) image = null;
    else if (picture !== undefined) {
      const sandbox = await ctx.getSandbox();
      const file = await resolveChatFile(sandbox, picture, await workspaceDirectory(ctx), ctx.abortSignal, !!ctx.session.auth.current?.attributes.webAudience);
      const { data } = await workspaceUpload(sandbox, file, ctx.abortSignal, AVATAR_INPUT_MAX_BYTES);
      image = await normalizeMemberPhoto(data);
    }
    if (defaultModel !== undefined) {
      const saved = await saveModelSettings(actor, { personalDefaultModel: defaultModel });
      if (!saved.ok && saved.error === "paid_plan_required") throw new Error(PAID_MODEL_MESSAGE);
      if (!saved.ok) throw new Error(`The model could not be changed (${saved.error}). Nothing changed.`);
    }
    if (changesProfile) await saveProfile(actor, patch.data);
    if (image !== undefined) await saveMemberPhoto(actor.userId, image, { orgId: actor.organizationId, source: "agent" });
    if (department !== undefined) {
      const saved = await saveMemberDepartment(actor, { department });
      if (!saved.ok) throw new Error("Your department could not be saved. A current team membership is required.");
    }
    if (defaultEmailOrg !== undefined) {
      if (defaultEmailOrg === null) await deleteDefaultEmailOrg(actor.userId);
      else await saveDefaultEmailOrg(actor.userId, defaultEmailOrg);
    }
    if (taskSummaries !== undefined) await setSummaryOptOut(actor.userId, !taskSummaries, "agent");
    return { ok: true, settings: (await current(ctx.session.auth)).settings };
  },
});

export default defineDynamic(async ctx => {
  if (!ctx.turn) return null;
  // Offered to members without an account too, who are refused when they call it. A tool list that depends on
  // the speaker would break the prompt cache of a shared room.
  return await turnVerifiedInteractiveChat(ctx) ? { user_settings: userSettings } : null;
});
