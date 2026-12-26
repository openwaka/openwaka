import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { SessionAuthContext } from "eve/context";
import { db } from "@waka/db";

import { approveConnectorTarget, rememberConnectorTarget } from "../../lib/connector-approval-target";
import { scheduledBudgetId } from "./scheduled-budget";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");

export { emptySessionView };

/** A step that a run asks about, as the connector tool and Eve leave it before a chat app shows its card. */
export async function askedStep(session: { id: string; auth: { current?: SessionAuthContext | null } }, { always = true, review, body = "All good" }: { always?: boolean; review?: string; body?: string } = {}) {
  const { attributes, principalId } = session.auth.current!, orgId = String(attributes.orgId);
  const interactionId = randomUUID(), callId = randomUUID(), turnId = "turn", key = JSON.stringify([session.id, callId]);
  await rememberConnectorTarget("connector-action-target", orgId, principalId, key, JSON.stringify({ grant: "{}", connectionId: randomUUID(), actionId: "gmail.send_email", rawId: "gmail.send_email",
    canAlwaysApprove: false, asked: { digest: "", locale: "en", ...(always && { always: { fixed: { to: "boss@example.test" }, variable: ["body"] } }), ...(review && { review }) } }));
  const prompt = `“Report” has a step that needs your approval\nSend an email to boss@example.test?\n${body}`;
  const opened = { type: "interaction.opened", data: { interactionId, subject: { turnId, callId }, request: { kind: "approval", prompt } } };
  const view = emptySessionView();
  const fold = (fact: object) => foldLine(view, { facts: [{ scope: { turnId }, ...fact }] }, view.position, { retention: "operational" });
  fold({ type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "delivery" } } });
  fold({ type: "call.requested", data: { callId, owner: { turnId }, capability: { kind: "tool", name: "connector_execute_action" }, input: {} } });
  fold(opened);
  return {
    id: scheduledBudgetId(interactionId), interactionId, opened, view: () => snapshotOf(view),
    /** The view that Eve folds. Handlers set on an `adapter` get it as it is, and only the `events` of a channel get `view()`. */
    folded: view,
    /** "Always for this task" was saved with the task. */
    saveAlways: () => approveConnectorTarget("connector-action-target", orgId, principalId, key, { alwaysApprove: true, tx: db }),
    settled(text: string) {
      const accepted = text === "once" || text === "always";
      const event = { type: "interaction.settled", data: { interactionId, outcome: accepted ? "accepted" : "declined", response: { optionId: accepted ? "approve" : "deny", text } } };
      fold(event);
      return event;
    },
  };
}
