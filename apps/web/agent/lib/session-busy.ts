/**
 * Whether a session has a turn that has not settled or an interaction (approval, question, sign-in) that is still open.
 * Reads the recorded stream to its current tail without following it, so it changes nothing. A turn that starts after
 * this read is still steered by the message; that window is between this check and the message's delivery.
 */
export async function sessionBusy(session: { stream(options?: { follow?: boolean }): AsyncIterable<{ type: string; data?: unknown }> }) {
  const turns = new Set<string>();
  const interactions = new Set<string>();
  for await (const event of session.stream({ follow: false })) {
    const data = (event.data ?? {}) as { turnId?: unknown; interactionId?: unknown };
    const turn = typeof data.turnId === "string" ? data.turnId : "";
    const interaction = typeof data.interactionId === "string" ? data.interactionId : "";
    if (event.type === "turn.started") turns.add(turn);
    else if (event.type === "turn.settled") turns.delete(turn);
    else if (event.type === "interaction.opened") interactions.add(interaction);
    else if (event.type === "interaction.settled") interactions.delete(interaction);
  }
  return turns.size > 0 || interactions.size > 0;
}
