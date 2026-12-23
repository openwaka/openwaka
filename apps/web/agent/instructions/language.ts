import { defineDynamic, defineInstructions, type DynamicContext } from "eve/instructions";

import { LANGUAGE_NAMES } from "../../lib/locale";
import { memberPreferences } from "../lib/member-preferences";
import { memberScope } from "../lib/tool-support";

export async function languageInstruction(ctx: DynamicContext) {
  const scope = memberScope(ctx.session.auth);
  if (!scope) return null;
  const { replyLanguage, teamLanguage } = await memberPreferences(ctx, scope);
  const language = LANGUAGE_NAMES[replyLanguage];
  const scheduled = ctx.session.auth.current?.attributes.scheduledOccurrenceId;
  // The trigger note and instructions ask a run to follow its conversation. A team's own setting comes before that.
  const content = scheduled ? teamLanguage
    ? `Write this scheduled run in ${language}, the team's reply language, even where other instructions say to follow the conversation, unless its own instruction asks for another language.`
    : `Write this scheduled run in the language its creator uses in this conversation, or else the language of its instruction, unless that instruction asks for another one. If neither is clear, use ${language}.` :
    `If the user's latest message has no clear language (only a file, image, link, number or emoji), reply in ${language}.`;
  // In a shared room this changes with the speaker, so it goes into the history and leaves the cached system prompt alone.
  return defineInstructions({ role: "user", content: ctx.session.auth.current?.authenticator === "waka-imessage"
    ? content + " This reply is delivered by text. After sending something, confirm the outcome in one short sentence with only the recipient and key facts. Omit the sender, account label, subject line and quoted message."
    : content });
}

export default defineDynamic(languageInstruction);
