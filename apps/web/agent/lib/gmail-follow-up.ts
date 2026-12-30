import { claimGoalReply, enqueueEvent, incomingGmailId, type ConnectionAccount } from "@waka/db";
import type { ToolContext } from "eve/tools";
import { readWatchedThread, visibleConnectorAccounts } from "../integrations/connectors";
import { saveAppTrigger } from "./app-triggers";
import { record } from "./tool-support";

const triggerId = "gmail.on_message_received";

/** The scheduled check is already committed. A failed subscription must never lose it. */
export async function watchGmailReply(ctx: ToolContext, actor: { organizationId: string; userId: string; memberId: string },
  task: { id: string; title: string; instruction: string }, input: { account: string; threadId: string }) {
  const { threadId } = input;
  let saved;
  let account: ConnectionAccount;
  try {
    const accounts = (await visibleConnectorAccounts(ctx.session.auth, "gmail"))
      .filter(a => a.label === input.account && a.status === "active");
    if (accounts.length !== 1 || (!accounts[0].isOwner && accounts[0].scope !== "team")) throw new Error("Account unavailable.");
    account = accounts[0];
    saved = await saveAppTrigger({ ...actor, privateChat: true }, {
      title: task.title, instruction: task.instruction, connectionId: account.id, triggerId,
      goal: { id: task.id, followUp: true, match: { threadId: [threadId] } },
    }, (_, target) => {
      if (target.connectedAccountId !== account.connectedAccountId || target.remoteUserId !== account.subjectId) throw new Error("Account changed.");
    });
  } catch {
    return { watching: false, note: "Only the scheduled check was saved. Say early Gmail alerts are unavailable. Do not promise to watch for replies." };
  }
  try {
    // A reply may predate the subscription. Route it only to this new handler.
    const messages = await readWatchedThread(ctx, account, threadId);
    for (const message of messages.slice().reverse()) {
      const thread = record(message)?.threadId;
      if (thread && thread !== threadId) continue;
      const messageId = incomingGmailId(message, account.label);
      if (!messageId) continue;
      if (!await claimGoalReply(task.id, account.id, messageId)) break;
      const payload = { threadId, messageId };
      const body = JSON.stringify({ triggerId, payload });
      const queued = await enqueueEvent(actor.organizationId, saved.sourceId, Buffer.byteLength(body), saved.handlerId, undefined, payload);
      if (queued.status !== 202) throw new Error("Check unavailable.");
      const { dispatchEvents } = await import("./event-dispatch");
      await dispatchEvents(ctx.to, queued.runs, body);
      // One check reads the whole conversation, including earlier replies.
      return { watching: true, note: "A possible reply is being checked separately. Do not report it or check again here." };
    }
    return { watching: true };
  } catch {
    return { watching: true, note: "New alerts are active but the initial thread check failed. Tell the requester. Keep the scheduled check." };
  }
}
