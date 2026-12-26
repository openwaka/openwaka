const BREAK = "\f";

/**
 * An approval that needs more room than one message: what it covers as the messages to send first, then the short card.
 * All of it is the one prompt Eve keeps for the call. No other prompt starts with the break, and content on a card has
 * its whitespace collapsed, so nothing in a message can end it early or pose as the card.
 */
export const withDetails = (details: string[], card: string) => ["", ...details, card].join(BREAK);

/** What the approval card itself says, and the messages that have to arrive before it. */
export function splitDetails(prompt: string) {
  const details = prompt.startsWith(BREAK) ? prompt.slice(1).split(BREAK) : [prompt];
  return { card: details.pop()!, details };
}
