import { db, visibleGoals } from "@waka/db";
import { visibleReminderWhere } from "@waka/db/reminder-management";
import type { OrgActor } from "./org-context";
import { pluginRevision, pluginSkillName, type Installed } from "./plugin-store";

function reference(row: { id: string; title: string; status: string; nextRunAt: Date | null }, kind: "goal" | "task") {
  return { id: row.id, title: row.title, kind, paused: row.status === "paused", next: row.nextRunAt?.toISOString() };
}

async function affectedWork(actor: OrgActor, commands: Set<string>) {
  // Match a whole name or its installed command. A different package's command is one token.
  const mentionsSkill = (instruction: string) =>
    instruction.toLowerCase().match(/[a-z0-9_-]+/g)?.some(word => commands.has(word));
  const [tasks, goals] = await Promise.allSettled([
    db.query.reminder.findMany({
      where: { ...visibleReminderWhere(actor), status: { in: ["active", "paused"] } },
      columns: { id: true, title: true, status: true, nextRunAt: true, instruction: true, visibility: true, createdByUserId: true },
      orderBy: { createdAt: "desc" },
    }),
    visibleGoals({ organizationId: actor.organizationId, userId: actor.userId, memberId: actor.memberId! }),
  ]);
  const found: ReturnType<typeof reference>[] = [];
  if (tasks.status === "fulfilled") {
    for (const row of tasks.value) {
      if (row.visibility !== "org" && row.createdByUserId !== actor.userId) continue;
      if (mentionsSkill(row.instruction)) found.push(reference(row, "task"));
    }
  }
  if (goals.status === "fulfilled") {
    for (const { row, platform, memberId } of goals.value) {
      if (row.status !== "active" && row.status !== "paused") continue;
      // A title alone does not grant access to the instruction. Skip other members' private work,
      // even when invited, and don't ask Slack to look up any additional channels.
      const own = row.createdByUserId === actor.userId && memberId === actor.memberId;
      if (!own && !(platform === "web" && row.visibility === "org")) continue;
      if (mentionsSkill(row.instruction)) found.push(reference(row, "goal"));
    }
  }
  return { tasks: found, incomplete: tasks.status === "rejected" || goals.status === "rejected" };
}

/** Mirror changePlugin and syncPluginServices, including interrupted installs and retries.
 * A manifest may name an unregistered service, or a standalone account may share the same host. */
export async function pluginRemoval(actor: OrgActor, item: Installed) {
  const skills = item.skills.map(skill => skill.name);
  const commands = new Set(skills.flatMap(name => [name, pluginSkillName(item.name, name)]));
  const [rows, work] = await Promise.all([
    item.connections.length || item.servicesPending ? db.query.mcpServer.findMany({
      where: { organizationId: actor.organizationId, pluginInstallationId: item.id },
      columns: { name: true, url: true }, orderBy: { name: "asc" },
    }) : [],
    commands.size ? affectedWork(actor, commands) : { tasks: [], incomplete: false },
  ]);
  const services = rows.map(row => ({ name: row.name, domain: URL.parse(row.url)?.host ?? "" }));
  return { revision: pluginRevision(item), skills, services, ...work };
}

export type PluginRemoval = Awaited<ReturnType<typeof pluginRemoval>>;
