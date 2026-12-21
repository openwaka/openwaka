import { createHash } from "node:crypto";
import { db, normalizeInboxSender } from "@waka/db";
import { defineState } from "eve/context";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { changeInboxSender, workspaceInboxStatus } from "../../lib/api/workspace-inbox";
import { INBOX_APPROVAL_COPY } from "../../lib/approval-copy";
import { approveConnectorTarget, consumeConnectorTarget, rememberConnectorTarget } from "../../lib/connector-approval-target";
import { LOCALES } from "../../lib/locale";
import { sameMemberResponder } from "../lib/approval-ux";
import { interactiveMember, requireWorkspaceMember, teamAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { parseToolInput, type MemberAuth } from "../lib/tool-support";

const inputSchema = z.object({
  action: z.enum(["add", "remove"]),
  pattern: z.string().describe("One exact email address or bare domain, without wildcards."),
  language: z.enum(LOCALES).optional().describe("Language of the request for the confirmation card."),
}).strict();
const adminOnly = "A team admin must request and approve this change in their own chat. Nothing changed.";
const prefix = "workspace-inbox-target";
const cards = defineState<{ turn: string; prompts: Record<string, string> }>("waka.inbox.cards", () => ({ turn: "", prompts: {} }));

async function actor(auth: MemberAuth) {
  const { orgId, memberId, userId } = await requireWorkspaceMember(auth);
  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId: orgId, userId }, columns: { role: true },
  });
  if (!member) throw new Error("A current team member is required.");
  return { organizationId: orgId, userId, role: member.role };
}

function change(orgId: string, input: unknown) {
  const { action, pattern, language } = parseToolInput(inputSchema, input);
  const rule = normalizeInboxSender(pattern);
  if (!rule) throw new Error("Enter one email address or bare domain.");
  const pin = createHash("sha256").update(JSON.stringify([orgId, action, rule.pattern])).digest("hex");
  return { action, rule, language, pin };
}

export function workspaceInboxTools() {
  return {
    workspace_inbox_status: defineTool({
      description: "Show the team's inbound email address, setup status and allowed senders.",
      inputSchema: z.object({}).strict(),
      async execute(_input, ctx) {
        const { address, configured, canManage, senders } = await workspaceInboxStatus(await actor(ctx.session.auth));
        return { address, configured, canManage, senders: senders.map(({ pattern, kind }) => ({ pattern, kind })) };
      },
    }),
    update_workspace_inbox_senders: defineTool({
      description: "Only on a team admin's explicit request, add or remove one allowed sender for the team inbox. Always requires their approval.",
      availableInSubagents: false,
      inputSchema,
      approval: {
        async request({ session, callId, toolInput }) {
          const { organizationId, userId, role } = await actor(session.auth);
          if (!isOrgAdminRole(role)) return { type: "denied", reason: adminOnly };
          let proposed;
          try {
            proposed = change(organizationId, toolInput);
          } catch (error) {
            return { type: "denied", reason: (error as Error).message };
          }
          const locale = proposed.language ?? await memberLocale(userId);
          const prompt = INBOX_APPROVAL_COPY[locale][proposed.action] + "\n" + proposed.rule.pattern;
          await rememberConnectorTarget(prefix, organizationId, userId, JSON.stringify([session.id, callId]), proposed.pin);
          const turn = session.turn.id;
          cards.update(prev => ({ turn, prompts: { ...(prev.turn === turn && prev.prompts), [callId]: prompt } }));
          return "user-approval";
        },
        prompt({ callId }) {
          const prompt = cards.get().prompts[callId];
          if (!prompt) throw new Error("Request a new inbox approval.");
          return prompt;
        },
        async response(ctx) {
          const same = sameMemberResponder(ctx);
          if (same.status !== "allowed") return same;
          const live = await actor({ current: ctx.response.principal }).catch(() => null);
          if (!live || !isOrgAdminRole(live.role) || live.organizationId !== ctx.request.principal?.attributes.orgId) {
            return { status: "rejected", reason: adminOnly };
          }
          const key = JSON.stringify([ctx.session.id, ctx.request.callId]);
          if (ctx.response.decision === "deny") {
            await consumeConnectorTarget(prefix, live.organizationId, live.userId, key);
          } else {
            const { pin } = change(live.organizationId, ctx.request.toolInput);
            if (!await approveConnectorTarget(prefix, live.organizationId, live.userId, key, { expected: pin })) {
              return { status: "rejected", reason: "Request a new inbox approval." };
            }
          }
          return same;
        },
      },
      async execute(input, ctx) {
        const live = await actor(ctx.session.auth);
        if (!isOrgAdminRole(live.role)) throw new Error(adminOnly);
        if (!ctx.approval) throw new Error("Admin approval required.");
        const { action, rule, pin } = change(live.organizationId, input);
        const key = JSON.stringify([ctx.session.id, ctx.callId]);
        if (await consumeConnectorTarget(prefix, live.organizationId, live.userId, key) !== "approved:" + pin) {
          throw new Error("Request a new inbox approval.");
        }
        const { changed } = await changeInboxSender(live, action === "add" ? { action, rule } : { action, target: { pattern: rule.pattern } }, "agent");
        return { action, pattern: rule.pattern, changed };
      },
    }),
  };
}

export default defineDynamic(async ctx => {
  if (!interactiveMember(ctx.session.auth)) return null;
  const room = await turnChatAudience(ctx);
  return room.teamAllowed && teamAudience(room.audience) ? workspaceInboxTools() : null;
});
