import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { defineState } from "eve/context";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { WORKSPACE_APPROVAL_COPY } from "../../lib/approval-copy";
import { LOCALES, type Locale } from "../../lib/locale";
import { normalizeTeamPatch, PERSONALITIES, WORKSPACE_INSTRUCTIONS_MAX } from "../../lib/team-settings";
import { sameMemberResponder } from "../lib/approval-ux";
import { chatAudience, teamAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { memberScope, needsUserApproval, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";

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

function prompt(before: Awaited<ReturnType<typeof settings>>, next: ReturnType<typeof change>, locale: Locale) {
  const labels = WORKSPACE_APPROVAL_COPY[locale];
  const lines = [labels.question];
  if (next.personality !== undefined) {
    lines.push(`${labels.style} · ${labels[before.personality]} → ${labels[next.personality ?? "standard"]}`);
  }
  if (next.workspaceInstructions !== undefined) {
    const chars = Array.from(next.workspaceInstructions ?? "");
    lines.push(labels.instructions, chars.length > 320 ? chars.slice(0, 320).join("") + "…" : next.workspaceInstructions ?? labels.clear);
  }
  return lines.join("\n");
}

const cards = defineState<{ turnId: string; prompts: Record<string, string> }>(
  "waka.workspaceInstructions.cards", () => ({ turnId: "", prompts: {} }),
);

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
      description: "Only on a team admin's explicit request in this chat, change the team's communication style or replace its standing workspace instructions. Preserve unrelated instructions. The admin must approve.",
      inputSchema: updateInput,
      approval: {
        async request({ session, toolInput, callId }) {
          const decision = needsUserApproval(session.auth);
          if (decision !== "user-approval") return decision;
          const current = await settings(session.auth);
          if (!current.isAdmin) return { type: "denied", reason: adminOnly };
          let next;
          try {
            next = change(toolInput);
          } catch (error) {
            return { type: "denied", reason: (error as Error).message };
          }
          const card = prompt(current, next, next.language ?? await memberLocale(current.userId));
          const turnId = session.turn.id;
          cards.update(previous => ({ turnId, prompts: { ...(previous.turnId === turnId && previous.prompts), [callId]: card } }));
          return decision;
        },
        response: sameMemberResponder,
        prompt({ callId }) {
          const card = cards.get().prompts[callId];
          if (!card) throw new Error("Workspace settings approval details are unavailable.");
          return card;
        },
      },
      async execute(input, ctx) {
        const current = await settings(ctx.session.auth);
        if (!current.isAdmin) throw new Error(adminOnly);
        if (!ctx.approval) throw new Error("Changing workspace settings requires the admin's approval.");
        const { personality, workspaceInstructions } = change(input);
        await db.update(tables.organization).set({ personality, workspaceInstructions }).where(eq(tables.organization.id, current.orgId));
        for (const setting of ["personality", "workspaceInstructions"] as const) {
          if (input[setting] !== undefined) captureProductEvent("waka_preference_changed", { orgId: current.orgId, userId: current.userId, source: "agent" }, {
            scope: "team", setting_class: setting,
          });
        }
        return { ok: true, message: "Team settings saved." };
      },
    }),
  };
}

export default defineDynamic(async ctx => {
  if (!interactiveMember(ctx.session.auth)) return null;
  const room = await turnChatAudience(ctx);
  return room.teamAllowed && teamAudience(room.audience) ? workspaceInstructionTools() : null;
});
