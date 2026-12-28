import { createRequire } from "node:module";

type Interaction = { interactionId: string; request: object };

/** What Eve gives a channel's interaction handlers: a view with these open interactions, and `run`, which calls inside its context. */
export function eveInteractions(interactions: Interaction[], session: object = { sessionId: "test", auth: { current: null } }) {
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
  const context = new ContextContainer();
  context.set(SessionKey, session);
  const view = emptySessionView();
  for (const interaction of interactions) {
    const fact = { type: "interaction.opened", data: { ...interaction, subject: { turnId: "turn" } } };
    foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
  }
  return { view, run: <T>(call: () => Promise<T>): Promise<T> => contextStorage.run(context, call) };
}
