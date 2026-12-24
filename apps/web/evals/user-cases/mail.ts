import type { EveEvalSession } from "eve/evals";
import { bounded } from "../slack/observe";
import { id, type Actor, type Case, type Web } from "./fixture";
import { batchRows } from "@waka/protocol/batch-selection";

export const action = "connector_execute_action", batch = "connector_execute_batch";
export function message(n: number) {
  return { actionId: "gmail.send_email", input: { to: "desk" + n + "@example.test", subject: "Review " + n, body: "Note " + n } };
}
export const mailBatch = (account: string, count = 3) => ({ service: "gmail", account, scope: "personal",
  items: Array.from({ length: count }, (_, i) => message(i + 1)) });

export function select(sessionId: string, request: { prompt: string; interactionId: string }, batchSelection: string) {
  const card = batchRows(request.prompt);
  if (!card) throw new Error("Invalid Web batch preview");
  return { batchInteraction: sessionId + "." + request.interactionId, batchSelection,
    batchPreview: JSON.stringify([card.heading, card.rows]) };
}

export async function mailbox(f: Case, actor: Actor, account: string, team = false, service: "gmail" | "googledrive" = "gmail") {
  const connector = f.setup.connector, row = id(), canary = id();
  const subject = team ? actor.orgId : actor.memberId;
  const seed = () => connector.seedAccount(service, subject, null, { "gmail.fetch_emails": { canary } });
  const { providerConfigId, connectedAccountId } = seed();
  await f.sql(`INSERT INTO connection(id,"organizationId",provider,"ownerMemberId","remoteUserId","remoteProjectId",
    "providerConfigId","connectedAccountId","accountLabel",status,"connectedByUserId","updatedAt")
    VALUES ($1,$2,$10,$3,$4,$5,$6,$7,$8,'active',$9,now())`, row, actor.orgId, team ? null : actor.memberId,
    subject, connector.env.OOMOL_PROJECT_ID, providerConfigId, connectedAccountId, account, actor.userId, service);
  return { row, account, canary, connectedAccountId,
    attempts: () => connector.attempts.filter(c => c.connectedAccountId === connectedAccountId),
    async replace() {
      const next = seed();
      await f.sql('UPDATE connection SET "connectedAccountId"=$1,"updatedAt"=now() WHERE id=$2', next.connectedAccountId, row);
      return next.connectedAccountId;
    },
    async state() { return (await f.sql('SELECT status,"connectedAccountId" FROM connection WHERE id=$1', row))[0]; },
  };
}

export async function confirm(web: Web, session: EveEvalSession, label: string) {
  const response = await web.send("Approve");
  const turn = await bounded(session.nextTurn(), label + " settlement", web.f.signal);
  web.f.check(turn.status, label + " resumed", "completed");
  web.f.check(response.status, label + " confirmation accepted", 200);
}
