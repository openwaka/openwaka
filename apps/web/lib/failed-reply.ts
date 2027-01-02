/**
 * How Waka says in a reply that it could not finish (agent/lib/turn-failure.ts). A chat app shows these words as they are. The
 * page finds them at the end of a reply and shows them as what they are, in the reader's language. A test compares them.
 */
const NOTICES = [
  ["error", /I hit an error while handling your request\. Please try again\./],
  ["error", /This session could not recover from an error\. Send a new message to continue\./],
  ["refused", /The AI model declined this request, so I could not finish it\. Sending the same message again will probably not help\. Please rephrase it or ask in a new conversation\./],
  ["payment", /(?:Setall|Waka)[’']s AI needs a payment method before it can reply\. Ask your deployment admin to add one in Vercel AI Gateway\./],
  ["model", /(?:Setall|Waka)[’']s current AI model is unavailable(?: on this plan| at the configured model endpoint)?\. Ask your deployment admin to choose an available model\./],
] as const;
const ID = /\n\nError id: (\S+)$/;

export type FailedReply = {
  /** What Waka had written before. */
  body: string;
  /** `error` may work the next time. The others need another request, or an admin first. */
  reason: (typeof NOTICES)[number][0];
  /** Finds the error in the logs. */
  errorId?: string;
};

export function failedReply(text: string): FailedReply | null {
  const said = text.trimEnd(), id = ID.exec(said);
  const words = id ? said.slice(0, id.index) : said;
  for (const [reason, notice] of NOTICES) {
    const found = new RegExp(`(?:^|\\n\\n)${notice.source}$`).exec(words);
    // The history escapes what Markdown would read, such as an underscore.
    if (found) return { body: words.slice(0, found.index), reason, ...(id && { errorId: id[1]!.replace(/\\([!-/:-@[-`{-~])/g, "$1") }) };
  }
  return null;
}
