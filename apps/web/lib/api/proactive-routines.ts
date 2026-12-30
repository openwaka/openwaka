import type { Locale } from "../locale";
import { teamsEnabled } from "../teams-config";
import { slackConnectionForTeam } from "../slack-connection";
import { openSlackChannels } from "../slack-joined-channels";
import { plannedAt, ROUTINE_KINDS, routineStatus, routineTeam, type RoutineKind, type RoutineState } from "../proactive-updates";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const COPY: Record<Locale, Record<RoutineKind, { title: string; description: string }>> = {
  en: {
    heartbeat: { title: "Heartbeat", description: "Looks for stuck work in scheduled team automations, Docs, and Slack and Teams channels, and offers help when it finds some." },
    workflow_discovery: { title: "Workflow Discovery", description: "Looks for work people repeat by hand and suggests what Setall could take over." },
  },
  zh: {
    heartbeat: { title: "进展检查", description: "查看按时间运行的团队自动任务、文档，以及 Slack 和 Teams 频道，发现卡住的工作时主动提出帮忙。" },
    workflow_discovery: { title: "重复工作发现", description: "找出大家反复手动做的工作，建议哪些可以交给 Setall。" },
  },
  "pt-BR": {
    heartbeat: { title: "Heartbeat", description: "Procura trabalho parado nas automações da equipe por horário, nos documentos e nos canais do Slack e do Teams e oferece ajuda quando encontra algo." },
    workflow_discovery: { title: "Descoberta de rotinas", description: "Procura trabalho que as pessoas repetem à mão e sugere o que a Setall pode assumir." },
  },
  de: {
    heartbeat: { title: "Heartbeat", description: "Sucht in geplanten Team-Automatisierungen, Dokumenten sowie Slack- und Teams-Kanälen nach blockierter Arbeit und bietet Hilfe an, wenn etwas feststeckt." },
    workflow_discovery: { title: "Wiederkehrende Arbeit erkennen", description: "Sucht nach Arbeit, die Personen immer wieder von Hand erledigen, und schlägt vor, was Setall übernehmen kann." },
  },
};

export const routineTitle = (kind: RoutineKind, locale: Locale) => COPY[locale][kind].title;

/** The page waits this long for Slack at most. */
const PAGE_WAIT_MS = 3_000;

export type RoutineView = {
  kind: RoutineKind;
  title: string;
  description: string;
  status: RoutineState["status"];
  /** `not_enabled`: off until an admin turns it on. */
  pauseReason: RoutineState["pauseReason"] | "not_enabled";
  lastRunAt: string | null;
  /** The planned check. A quiet team's run can still be skipped then. */
  nextEligibleAt: string | null;
};
export type RoutinesView = { items: RoutineView[]; timeZone: string; chatConnected: boolean; canManage: boolean };

/** Both routines, also those without a row. What Waka is told to do is never included. */
export async function routinesView({ organizationId, role }: OrgActor, locale: Locale, now = new Date()): Promise<RoutinesView | null> {
  const team = await routineTeam(organizationId);
  if (!team) return null;
  const chatConnected = !!team.slackConnection || (!!team.teamsConnection && await teamsEnabled(organizationId));
  return {
    timeZone: team.timeZone, chatConnected, canManage: isOrgAdminRole(role),
    items: ROUTINE_KINDS.map(kind => {
      const row = team.proactiveRoutines.find(item => item.kind === kind);
      const { status, pauseReason } = routineStatus(kind, row);
      const next = status === "active" && chatConnected && (row || team.timeZoneKnown) ? row?.nextEligibleAt ?? plannedAt(kind, row, team, now) : null;
      return {
        kind, ...COPY[locale][kind], status, pauseReason,
        lastRunAt: row?.lastRunAt?.toISOString() ?? null, nextEligibleAt: next?.toISOString() ?? null,
      };
    }),
  };
}

export type RoutinesPage = RoutinesView & {
  /** Waka is in no Slack channel these routines can read. False also when Slack did not answer. */
  noSlackChannels: boolean;
};

/** The console page, which also says when the checks have no Slack channel to read. */
export async function routinesPage(actor: OrgActor, locale: Locale): Promise<RoutinesPage | null> {
  const view = await routinesView(actor, locale);
  return view && { ...view, noSlackChannels: view.items.some(item => item.nextEligibleAt) && await lacksSlackChannels(actor.organizationId) };
}

async function lacksSlackChannels(organizationId: string) {
  const team = await routineTeam(organizationId);
  // A team with Teams has other channels to read.
  if (!team?.slackConnection || (team.teamsConnection && await teamsEnabled(organizationId))) return false;
  try {
    const connection = await slackConnectionForTeam(team.slackConnection.slackTeamId, true);
    if (connection?.organizationId !== organizationId) return false;
    return !(await openSlackChannels(connection.botToken, AbortSignal.timeout(PAGE_WAIT_MS))).length;
  } catch {
    return false;
  }
}
