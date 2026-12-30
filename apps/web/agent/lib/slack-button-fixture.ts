import { renderInteractionControls } from "eve/channels/slack";

/**
 * The action IDs Eve gives the Approve and Deny buttons of a card in a direct message, for a request from `thread`.
 * Cards sent before Eve 1.31 carry the thread without the session address, and people can still press them.
 */
export function slackButtonIds(thread: string, interactionId: string, sessionAddress?: string) {
  const [channelId, threadTs] = thread.split(":") as [string, string];
  const controls = renderInteractionControls({ interactionId, status: "open", turnId: "turn", stepIndex: 0,
    request: { kind: "approval", prompt: "Send?", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] },
  }, { route: { channelId, threadTs, ...(sessionAddress && { continuationToken: sessionAddress }) } });
  return controls!.elements.map(element => element.action_id) as [approve: string, deny: string];
}
