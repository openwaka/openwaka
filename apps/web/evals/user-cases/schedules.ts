import { id, type Actor, type Case, type Session } from "./fixture";

export async function scheduledTools(f: Case, session: Session) {
  const { reminderTools } = await import("../../agent/tools/reminders");
  const tools = await reminderTools({ session, abortSignal: f.signal, now: new Date(),
    memo: (_: unknown, read: () => unknown) => read() } as never);
  if (!tools) throw new Error("No reminder tools");
  return tools;
}

export async function task(f: Case, actor: Actor, visibility = "personal", mode = visibility === "org" ? "task" : "conversation",
  platform = "web", title = "Status check", instruction = "Check status and summarize.") {
  const { webThreadId } = await import("@waka/db");
  const channelId = platform === "web" ? webThreadId(actor.memberId) : id();
  const [prior] = await f.sql<{ id: string }>('SELECT id FROM chat WHERE "organizationId"=$1 AND "channelId"=$2 AND "threadRootId"=$3',
    actor.orgId, channelId, actor.memberId);
  const chatId = prior?.id ?? id(), reminderId = id();
  if (!prior) await f.sql(`INSERT INTO chat(id,"organizationId",platform,"channelId","chatType","threadRootId")
    VALUES ($1,$2,$3,$4,'p2p',$5)`, chatId, actor.orgId, platform, channelId, actor.memberId);
  const at = new Date(Math.floor(Date.now() / 60000) * 60000 + 86400000).toISOString();
  await f.sql(`INSERT INTO reminder(id,"organizationId","createdByUserId",title,instruction,kind,"localStart",
    "timeZone",visibility,"contextMode","nextRunAt","chatId","updatedAt")
    VALUES ($1,$2,$3,$4,$5,'once',$6,'UTC',$7,$8,$6,$9,now())`, reminderId, actor.orgId, actor.userId, title, instruction,
    at, visibility, mode, chatId);
  return { id: reminderId, chatId, at, title, channelId, state: async () =>
    (await f.sql<{ status: string; visibility: string; instruction: string; nextRunAt: Date }>("SELECT * FROM reminder WHERE id=$1", reminderId))[0] };
}
