import type { Thread } from "chat";

import { captureProductEvent } from "../../lib/analytics/product-server";
import type { Locale } from "../../lib/locale";
import { parseSignInTarget, resolveSignInLocale } from "./slack-sign-in";
import { signInEndedText, signInEnding, signInLocale, signInMember } from "./telegram-sign-in";
import type { MemberAuth } from "./tool-support";

type Context = {
  state: { plainSignIns?: Record<string, { service: string; locale: Locale }> };
  thread?: Thread | null;
  session?: { auth: MemberAuth };
};
type Event = {
  data: {
    interactionId: string;
    outcome?: string;
    subject?: object;
    request?: { kind?: string; signIn?: { name?: string; displayName?: string; url?: string; instructions?: string; waitsOn?: unknown } };
  };
};
type Handler = (event: Event, ctx: Context) => Promise<void>;

/**
 * Connector and chat app sign-ins in one-to-one chats without link buttons: the instructions and the whole address in the
 * member's language, then one line when the sign-in ends. Eve's default puts English lines around both. Other sign-ins keep
 * it. `post` sends to the member the turn runs for, and returns nothing when the chat is no longer theirs.
 */
export function installPlainSignIns(adapter: Record<string, unknown>, surface: "imessage" | "whatsapp",
  post: (auth: MemberAuth["current"], threadId: string, text: string) => Promise<unknown>) {
  const handlers = adapter as Record<"interaction.opened" | "interaction.settled", Handler | undefined>;
  const { "interaction.opened": defaultOpened, "interaction.settled": defaultSettled } = handlers;
  const send = (ctx: Context, text: string) => post(ctx.session?.auth.current ?? null, ctx.thread!.id, text)
    .catch(() => console.warn(`Could not send a ${surface} sign-in message`));

  handlers["interaction.opened"] = async (event, ctx) => {
    const { interactionId, request, subject } = event.data;
    const signIn = request?.kind === "sign-in" ? request.signIn : undefined;
    const target = parseSignInTarget(signIn?.name);
    if (!ctx.thread || !target || !signIn?.url || !signIn.instructions || signIn.waitsOn !== undefined || (subject && "responseId" in subject)) {
      return defaultOpened?.(event, ctx);
    }
    if (ctx.state.plainSignIns?.[interactionId]) return;
    const member = signInMember(ctx.session?.auth.current?.attributes);
    const connector = target.kind === "connector";
    const service = signIn.displayName ?? (connector ? target.service : target.channel);
    const locale = resolveSignInLocale(signIn.instructions, target, service, await signInLocale(member));
    if (!await send(ctx, `${signIn.instructions}\n\n${signIn.url}`)) return;
    if (member) captureProductEvent("waka_connection_prompt_presented", { ...member, source: "agent", key: interactionId }, {
      kind: connector ? "connector" : "channel", provider_class: connector ? "catalog" : target.channel, source_surface: surface,
    });
    ctx.state.plainSignIns = { ...ctx.state.plainSignIns, [interactionId]: { service, locale } };
  };

  handlers["interaction.settled"] = async (event, ctx) => {
    const { [event.data.interactionId]: shown, ...rest } = ctx.state.plainSignIns ?? {};
    // Eve posted nothing for a sign-in shown here, so it has no line of its own to add.
    await defaultSettled?.(event, ctx);
    if (!shown || !ctx.thread) return;
    ctx.state.plainSignIns = rest;
    const ending = signInEnding(event.data.outcome ?? "failed");
    await send(ctx, signInEndedText({ ...shown, ending }));
    if (ending === "connected") await ctx.thread.startTyping().catch(() => undefined);
  };
}
