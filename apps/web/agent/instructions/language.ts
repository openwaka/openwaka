import { defineDynamic, defineInstructions, type DynamicContext } from "eve/instructions";

import { LANGUAGE_NAMES } from "../../lib/locale";
import { memberPreferences } from "../lib/member-preferences";
import { voiceNote } from "../lib/voice-notes";
import { memberScope } from "../lib/tool-support";

export async function languageInstruction(ctx: DynamicContext) {
  const scope = memberScope(ctx.session.auth);
  if (!scope) return null;
  const { replyLanguage, teamLanguage, locale } = await memberPreferences(ctx, scope);
  const language = LANGUAGE_NAMES[replyLanguage];
  const { scheduledOccurrenceId: scheduled, scheduledContextMode, scheduledVisibility } = ctx.session.auth.current?.attributes ?? {};
  // The only place that sets a run's language. The trigger note is English and must not name one.
  // A run that continues a chat (follow-up, reminder, goal) keeps its language, as chat replies do. Only separate team tasks prefer the team's setting over the task instruction.
  const voice = !scheduled && await voiceNote(ctx, LANGUAGE_NAMES[locale]);
  const sharedRun = scheduledVisibility === "org" && scheduledContextMode !== "conversation";
  const content = scheduled ? teamLanguage && sharedRun
    ? `Write every message of this scheduled run in ${language}, whatever language the conversation or the task is in. This is the team's setting. Only a task that names its output language differs.`
    : scheduledContextMode === "task" && scheduledVisibility === "personal"
    ? `Write every message of this scheduled run in the language of its instruction, ignoring the trigger note. A task that names its output language uses that one. If none is clear, use ${language}.`
    : `Write every message of this scheduled run in the language its creator uses in this conversation, or else the language of its instruction, not the language of the trigger note. A task that names its output language uses that one. If none is clear, use ${language}.` :
    voice || `If the user's latest message has no clear language (only a file, image, link, number or emoji), keep the language of the conversation so far. If that isn't clear either, reply in ${language}.`;
  // In a shared room this changes with the speaker, so it goes into the history and leaves the cached system prompt alone.
  return defineInstructions({ role: "user", content: ctx.session.auth.current?.authenticator === "waka-imessage"
    ? content + " This reply is delivered by text. After sending something, confirm the outcome in one short sentence with only the recipient and key facts. Omit the sender, account label, subject line and quoted message."
    : content });
}

export default defineDynamic(languageInstruction);
