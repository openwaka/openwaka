import { db, sha256Hex, tables } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { WORKSPACE_APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { diffLines } from "../../lib/line-diff";
import { LOCALES, type Locale } from "../../lib/locale";
import { normalizeTeamPatch, PERSONALITIES, WORKSPACE_INSTRUCTIONS_MAX } from "../../lib/team-settings";
import { chatAudience, teamAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { memberScope, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";

const updateInput = z.object({
  personality: z.enum(PERSONALITIES).nullable().optional().describe("Standard (or null) for a neutral tone, warm for a friendly tone."),
  workspaceInstructions: z.string().nullable().optional().describe("Full replacement, up to 4,000 characters. Null clears the instructions."),
  language: z.enum(LOCALES).optional().describe("Language of the current request for the confirmation card."),
}).strict();

const adminOnly = "Only a team admin can change the communication style or workspace instructions. Ask an admin or view Team settings. Nothing changed.";
function interactiveMember(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  const scope = memberScope(auth);
  return scope?.memberId && scope.userId && !attrs?.scheduledOccurrenceId && !attrs?.scheduledSegmentId;
}

async function settings(auth: MemberAuth) {
  const room = await chatAudience(auth);
  if (!interactiveMember(auth) || !room.teamAllowed || !teamAudience(room.audience)) {
    throw new Error("Workspace settings require a verified internal chat.");
  }
  const { orgId, memberId, userId } = await requireMember(auth);
  if (!memberId || !userId) throw new Error("A current team member is required.");
  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId: orgId, userId },
    columns: { role: true },
    with: { organization: { columns: { personality: true, workspaceInstructions: true } } },
  });
  if (!member) throw new Error("A current team member is required.");
  return {
    orgId, userId, isAdmin: isOrgAdminRole(member.role),
    personality: member.organization.personality === "warm" ? "warm" : "standard",
    workspaceInstructions: member.organization.workspaceInstructions,
  } as const;
}

function change(input: unknown) {
  const parsed = parseToolInput(updateInput, input);
  const result = normalizeTeamPatch(parsed);
  if (!result.ok) throw new Error("Workspace instructions must be at most 4,000 characters.");
  const { personality, workspaceInstructions } = result.data;
  if (personality === undefined && workspaceInstructions === undefined) {
    throw new Error("Pass personality, workspaceInstructions or both.");
  }
  return { personality, workspaceInstructions, language: parsed.language };
}

function hasEffectiveChange(before: Awaited<ReturnType<typeof settings>>, next: ReturnType<typeof change>) {
  const styleChanged = next.personality !== undefined && (next.personality ?? "standard") !== before.personality;
  const instructionsChanged = next.workspaceInstructions !== undefined && next.workspaceInstructions !== before.workspaceInstructions;
  return { styleChanged, instructionsChanged };
}

function prompt(before: Awaited<ReturnType<typeof settings>>, next: ReturnType<typeof change>, locale: Locale) {
  const labels = WORKSPACE_APPROVAL_COPY[locale];
  const { styleChanged, instructionsChanged } = hasEffectiveChange(before, next);
  const lines = [labels.question];
  if (styleChanged) {
    lines.push(`${labels.style} · ${labels[before.personality]} → ${labels[next.personality ?? "standard"]}`);
  }
  if (instructionsChanged) {
    lines.push(labels.instructions);
    if (typeof next.workspaceInstructions !== "string") {
      lines.push(labels.clear);
    } else if (!before.workspaceInstructions) {
      lines.push(next.workspaceInstructions);
    } else {
      lines.push(...diffLines(before.workspaceInstructions, next.workspaceInstructions));
    }
  }
  return lines.join("\n");
}

// Only the fields being written belong to the review. Keep instruction text out of the approval cache.
function pin(current: Awaited<ReturnType<typeof settings>>, next: ReturnType<typeof change>) {
  return sha256Hex(Buffer.from(JSON.stringify({
    style: next.personality === undefined ? undefined : [current.personality, next.personality],
    instructions: next.workspaceInstructions === undefined ? undefined : [current.workspaceInstructions, next.workspaceInstructions],
  })));
}

export function workspaceInstructionTools() {
  return {
    workspace_instructions: defineTool({
      description: "Read the team's communication style and workspace instructions, including whether you can change them.",
      inputSchema: z.object({}).strict(),
      async execute(_input, ctx) {
        const { personality, workspaceInstructions, isAdmin } = await settings(ctx.session.auth);
        return { personality, workspaceInstructions, maxLength: WORKSPACE_INSTRUCTIONS_MAX, isAdmin };
      },
    }),
    update_workspace_instructions: defineTool({
      availableInSubagents: false,
      description: "Only on a team admin's explicit request in this chat, change the team's communication style or replace its standing workspace instructions. Preserve unrelated instructions. When it needs approval, the admin sees a card by itself.",
      inputSchema: updateInput,
      approval: reviewedApproval("workspace-instructions-target", async (input, { session }) => {
        const current = await settings(session.auth);
        if (!current.isAdmin) throw new Error(adminOnly);
        const next = change(input);
        const delta = hasEffectiveChange(current, next);
        if (!delta.styleChanged && !delta.instructionsChanged) throw new Error("No changes requested.");
        const locale = next.language ?? await memberLocale(current.userId);
        return {
          actor: { organizationId: current.orgId, userId: current.userId },
          pin: pin(current, next),
          prompt: prompt(current, next, locale),
          // A change too long for the check to read in full asks.
          autonomous: {
            action: "update_workspace_instructions", locale, reaches: "only how Waka works for this team", input: { changes: prompt(current, next, "en").split("\n").slice(1) },
            description: "Changes the team's communication style or the standing instructions Waka follows for everyone in the team. Lines with - go away, lines with + are new, and all other instructions stay. The replaced text is kept in the chat, so an admin can put it back.",
          },
        };
      }),
      async execute(input, ctx) {
        const current = await settings(ctx.session.auth);
        if (!current.isAdmin) throw new Error(adminOnly);
        const next = change(input);
        const requireSamePlan = await claimReview("workspace-instructions-target", { organizationId: current.orgId, userId: current.userId }, ctx);
        requireSamePlan(pin(current, next));
        const { personality, workspaceInstructions } = next;
        const org = tables.organization;
        const saved = await db.update(org).set({ personality, workspaceInstructions }).where(and(
          eq(org.id, current.orgId),
          personality === undefined ? undefined : sql`coalesce(${org.personality}, 'standard') = ${current.personality}`,
          workspaceInstructions === undefined ? undefined : sql`${org.workspaceInstructions} IS NOT DISTINCT FROM ${current.workspaceInstructions}`,
        )).returning({ id: org.id });
        if (!saved.length) throw new Error("The settings changed. Request fresh approval.");
        for (const setting of ["personality", "workspaceInstructions"] as const) {
          if (input[setting] !== undefined) captureProductEvent("waka_preference_changed", { orgId: current.orgId, userId: current.userId, source: "agent" }, {
            scope: "team", setting_class: setting,
          });
        }
        // Nothing else keeps the old text, and no card showed it.
        const kept = new Set(workspaceInstructions?.split("\n"));
        const replaced = ctx.approval || workspaceInstructions === undefined ? [] : (current.workspaceInstructions ?? "").split("\n").filter(line => line.trim() && !kept.has(line));
        return { ok: true, message: "Team settings saved.", ...(replaced.length && { replaced, next: "Quote every replaced line word for word in your reply, so that the admin can have it put back." }) };
      },
    }),
  };
}

export default defineDynamic(async ctx => {
  if (!interactiveMember(ctx.session.auth)) return null;
  const room = await turnChatAudience(ctx);
  return room.teamAllowed && teamAudience(room.audience) ? workspaceInstructionTools() : null;
});
