import { CHARGE_ROW_ID_PREFIX, db, routineStates, tables, webThreadId } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { emailLocale, type Locale } from "../../lib/locale";
import { evaluateQuietBackoff, nextRoutineSlot, shouldSkipHeartbeat, SYSTEM_ROUTINES, type RoutineKind } from "../../lib/proactive-updates";

// Scheduled notices go straight to the Chat SDK. Give Eve the notice as a prior assistant
// message only when the member replies to it, without turning its title into a user request.
export function routineReplyHistory(messages: readonly { id: string; text: string; author: { isMe?: boolean } }[], currentId: string) {
  const last = messages.findLast(item => item.id !== currentId);
  if (!last?.author.isMe || !last.id.startsWith("routine:")) return;
  return [{ role: "assistant" as const, id: last.id, text: last.text }];
}

const state = tables.proactiveRoutineState;
type Deliver = (threadId: string, id: string, text: string) => Promise<void>;
const followUps = {
  en: ["A team task needs attention", "Open Scheduled tasks to check the last run. What would help unblock it?", "Your team has repeated this work", "I can prepare a recurring summary of changes. What should it include, when should it run and who should receive it?"],
  zh: ["有一项团队任务需要跟进", "可以在定时任务中查看上次运行。需要我帮忙排查哪一步？", "团队多次做过这项工作", "我可以定期整理变化。要包含哪些内容，什么时候运行，发给谁？"],
  "pt-BR": ["Uma tarefa da equipe precisa de atenção", "Veja a última execução em Tarefas agendadas. Como posso ajudar a resolver o problema?", "A equipe repetiu este trabalho", "Posso resumir as mudanças periodicamente. O que incluir, quando executar e para quem enviar?"],
  de: ["Eine Teamaufgabe braucht Aufmerksamkeit", "Prüfe die letzte Ausführung unter Geplante Aufgaben. Wie kann ich helfen?", "Das Team hat diese Arbeit wiederholt", "Ich kann Änderungen regelmäßig zusammenfassen. Was soll hinein, wann und für wen?"],
};

async function suggestion(orgId: string, kind: RoutineKind, since: Date, locale: Locale) {
  // Only team-visible titles can reach an admin. Never inspect a private conversation or task instruction.
  const [match] = kind === "heartbeat" ? await db.execute<{ title: string }>(sql`
    SELECT r.title FROM reminder r
    JOIN LATERAL (SELECT * FROM reminder_occurrence WHERE "reminderId" = r.id
      ORDER BY "scheduledAt" DESC LIMIT 1) o ON true
    LEFT JOIN message m ON m.id = o."messageId"
    WHERE r."organizationId" = ${orgId} AND r.visibility = 'org' AND r."executionMode" = 'turn'
      AND r.status IN ('active','completed') AND o."scheduledAt" >= ${since}
      AND (o.status IN ('failed','missed') OR m.parts->0->'data'->>'taskOutcome' IN ('blocked','partial')
        OR EXISTS (SELECT 1 FROM message s WHERE s."turnId" = m.id AND s.status = 'failed'))
    ORDER BY o."scheduledAt" DESC LIMIT 1
  `, "objects") : await db.execute<{ title: string }>(sql`
    SELECT title FROM (
      SELECT r.title, max(o."scheduledAt") AS recent FROM reminder r
        JOIN reminder_occurrence o ON r.id = o."reminderId"
        WHERE r."organizationId" = ${orgId} AND r.visibility = 'org' AND r."executionMode" = 'turn'
          AND (o.trigger = 'manual' OR r.kind = 'once') AND o.status = 'executed'
        GROUP BY r.title HAVING count(*) >= 2
      UNION ALL
      SELECT d.title, max(v."createdAt") FROM doc d JOIN doc_version v ON v."docId" = d.id
        WHERE d."organizationId" = ${orgId} GROUP BY d.id HAVING count(*) >= 2
    ) recent_work WHERE recent > ${since} ORDER BY recent DESC LIMIT 1
  `, "objects");
  if (!match) return;
  const title = match.title.replace(/[^\p{L}\p{N} .()-]/gu, " ").trim();
  const [blocked, help, repeated, ask] = followUps[locale];
  return kind === "heartbeat" ? blocked + " — " + title + ". " + help : repeated + " — " + title + ". " + ask;
}

// Before the activity hook was installed, only incoming turns with recorded messages are visible.
// Exclude both the scheduled trigger and its separate billing anchor.
async function priorMessage(orgId: string) {
  const [message] = await db.execute<{ at: Date }>(sql`
    SELECT m."createdAt" AS at FROM message m
    WHERE m."organizationId" = ${orgId} AND m.role = 'user' AND m."createdByUserId" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM reminder_occurrence o WHERE o."messageId" = m.id
        OR o."messageId" = CASE WHEN starts_with(m.id, ${CHARGE_ROW_ID_PREFIX}) THEN substr(m.id, ${CHARGE_ROW_ID_PREFIX.length + 1}) END)
    ORDER BY m."createdAt" DESC LIMIT 1
  `, "objects");
  return message?.at ?? null;
}

export async function checkWorkspaceRoutines(orgId: string, deliver: Deliver, now = new Date()) {
  const [team, rows, activity, slack, paid, admin, members] = await Promise.all([
    db.query.organization.findFirst({ where: { id: orgId }, columns: { createdAt: true, timeZone: true, replyLanguage: true } }),
    routineStates(orgId),
    db.query.chatStateCache.findFirst({ where: { keyPrefix: "openwaka:activity", cacheKey: orgId }, columns: { updatedAt: true } }),
    db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { createdAt: true } }),
    db.query.subscription.findFirst({ where: { referenceId: orgId, status: { in: ["active", "trialing", "past_due"] } }, columns: { id: true } }),
    db.query.member.findFirst({ where: { organizationId: orgId, role: "admin" }, orderBy: { createdAt: "asc", id: "asc" }, columns: { id: true } }),
    db.$count(tables.member, eq(tables.member.organizationId, orgId)),
  ]);
  if (!team || !admin) return;
  const last = activity?.updatedAt ?? await priorMessage(orgId);
  for (const { kind } of SYSTEM_ROUTINES) {
    const row = rows.find(item => item.kind === kind);
    if (row && row.status !== "active") continue;
    const count = row?.proposalCount ?? 0;
    const due = row ? row.nextRunAt ?? nextRoutineSlot(kind, row.updatedAt, team.timeZone, count)
      : nextRoutineSlot(kind, team.createdAt, team.timeZone);
    // Do not undo a manual resume just because the same quiet period is still in progress.
    const resumed = row?.lastSkipReason === "small_workspace_quiet" && row.lastSkippedAt &&
      (!last || last <= row.lastSkippedAt);
    const quiet = evaluateQuietBackoff({
      isPaidPlan: !!paid, memberCount: members, installedAt: slack?.createdAt ?? team.createdAt,
      lastHumanActivityAt: last, currentStatus: "active", pauseReason: null, isSlack: !!slack && !resumed, now,
    });
    const paused = quiet.status === "auto_paused";
    if (row?.nextRunAt && due > now && !paused) continue;
    const noMessages = kind === "heartbeat" && shouldSkipHeartbeat({ lastRunAt: row?.lastRunAt ?? null, lastVisibleMessageAt: last });
    // Keep the original quiet period identifiable across successive skips after an admin resumes.
    const skip = paused ? quiet.pauseReason : resumed && (quiet.skip || noMessages) ? "small_workspace_quiet"
      : quiet.skip ? "free_21d_quiet" : noMessages ? "no_new_messages" : null;
    const run = !paused && due <= now;
    const values = {
      status: quiet.status, pauseReason: quiet.pauseReason, updatedAt: now,
      nextRunAt: paused ? null : run ? nextRoutineSlot(kind, now, team.timeZone, count) : due,
      ...(run && !skip && { lastRunAt: now }),
      ...((run || paused) && skip && { lastSkippedAt: now, lastSkipReason: skip }),
    };
    // Advance the slot before delivery. A concurrent scheduler or admin change wins over a stale read.
    const changed = row
      ? await db.update(state).set(values).where(and(eq(state.organizationId, orgId), eq(state.kind, kind),
          eq(state.status, "active"), eq(state.updatedAt, row.updatedAt))).returning()
      : await db.insert(state).values({ organizationId: orgId, kind, ...values }).onConflictDoNothing().returning();
    if (!changed.length || (!run && !paused)) continue;
    const record = (outcome: string) => captureProductEvent("waka_routine_checked", { orgId, source: "system" }, { kind, outcome });
    if (skip) { record(paused ? "paused" : "skipped"); continue; }
    try {
      const since = new Date(Math.max((row?.lastRunAt ?? team.createdAt).getTime(), now.getTime() - 30 * 86_400_000));
      const text = await suggestion(orgId, kind, since, emailLocale(team.replyLanguage));
      if (!text) { record("quiet"); continue; }
      const [recipient] = await db.select({ id: tables.member.id }).from(tables.member)
        .innerJoin(state, eq(tables.member.organizationId, state.organizationId))
        .where(and(eq(tables.member.id, admin.id), eq(tables.member.role, "admin"), eq(state.organizationId, orgId),
          eq(state.kind, kind), eq(state.status, "active"), eq(state.updatedAt, now)));
      if (!recipient) continue;
      await deliver(webThreadId(recipient.id), "routine:" + randomUUID(), text);
      record("delivered");
      if (kind === "workflow_discovery") {
        await db.update(state).set({ proposalCount: count + 1, nextRunAt: nextRoutineSlot(kind, now, team.timeZone, count + 1) })
          .where(and(eq(state.organizationId, orgId), eq(state.kind, kind), eq(state.status, "active"), eq(state.updatedAt, now)));
      }
    } catch { record("failed"); }
  }
}

export async function dispatchSystemRoutines(deliver: Deliver) {
  const teams = await db.execute<{ id: string }>(sql`
    SELECT o.id FROM organization o LEFT JOIN proactive_routine_state r ON r."organizationId" = o.id
    WHERE EXISTS (SELECT 1 FROM member m WHERE m."organizationId" = o.id AND m.role = 'admin')
    GROUP BY o.id HAVING count(r.kind) < 2 OR bool_or(r.status = 'active' AND (r."nextRunAt" IS NULL OR r."nextRunAt" <= now()))
    ORDER BY min(r."nextRunAt") NULLS FIRST LIMIT 200
  `, "objects");
  for (const team of teams) {
    await checkWorkspaceRoutines(team.id, deliver).catch(() => console.warn("System routine check failed"));
  }
}
