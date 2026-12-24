import { computed, locale, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { isChatDocLink } from "../../../packages/protocol/src/chat-media";
import { api, get, loadMe, me, serverUrl } from "./session";

type Schedule = { kind: "once" | "weekly" | "monthly" | "interval"; at?: string; time?: string; weekdays?: number[]; dayOfMonth?: number; everyMinutes?: number };
export type Task = { id: string; title: string; status: string; schedule: Schedule | null; visibility: "personal" | "org"; canManage?: boolean };
export type Doc = { id: string; title: string; kind: "doc" | "site"; creatorName: string | null; version: { createdAt: string } | null; pinned?: string | null };

/** The doc behind a link in the conversation. Null leaves the link to the browser: a site, another page, or a doc this member cannot read. */
export async function linkedDoc(link: string): Promise<Doc | null> {
  if (!isChatDocLink(link, new URL(serverUrl("/")).origin)) return null;
  const { pathname, searchParams } = new URL(serverUrl(link));
  const pinned = searchParams.get("version");
  const doc = await get<Doc>(`/api/docs/${pathname.split("/")[2]}${pinned ? `?version=${pinned}` : ""}`).catch(() => null);
  return doc?.kind === "doc" ? { ...doc, creatorName: null, pinned } : null;
}

/** The member's team, its scheduled tasks and its docs. Lists load when their view opens. */
export function createWorkspace() {
  const team = computed(() => me()?.organizations.find((organization) => organization.id === me()?.orgId) ?? null);
  const tasks = signal<Task[] | null>(null);
  const docs = signal<Doc[] | null>(null);
  const failed = signal(false);
  const saveFailed = signal(false);

  async function loadTeam() {
    if (!team()) await loadMe();
    const current = team();
    if (!current) throw new Error("No team");
    return current.id;
  }

  async function load(read: (orgId: string) => Promise<void>) {
    failed.set(false);
    saveFailed.set(false);
    try {
      await read(await loadTeam());
    } catch {
      failed.set(true);
    }
  }

  const loadTasks = () => load(async (orgId) => {
    const { items } = await get<{ items: Task[] }>(`/api/orgs/${orgId}/reminders`);
    tasks.set(items.filter((task) => task.status === "active" || task.status === "paused"));
  });

  const loadDocs = () => load(async (orgId) => {
    docs.set((await get<{ items: Doc[] }>(`/api/orgs/${orgId}/docs?sort=updated&limit=50`)).items);
  });

  /** Shows the switch at its new place at once, and puts it back when the server refuses. */
  async function setActive(task: Task, active: boolean) {
    if (!task.canManage) {
      const { action } = await AlertDialog.show({
        title: t("schedule.pause_title", { title: task.title }), description: t("schedule.pause_body"),
        actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "pause", label: t("schedule.pause") }],
      });
      if (action !== "pause") return;
    }
    const mark = (status: string) => tasks.update((list) => list?.map((item) => item.id === task.id ? { ...item, status } : item) ?? null);
    saveFailed.set(false);
    mark(active ? "active" : "paused");
    const response = await api(`/api/orgs/${team()!.id}/reminders/${task.id}`, { method: "PATCH", body: { status: active ? "active" : "paused" } }).catch(() => null);
    if (!response?.ok) {
      mark(task.status);
      saveFailed.set(true);
      Haptics.notification("error");
    }
  }

  void loadTeam().catch(() => null);
  return { team, loadTeam, tasks, docs, failed, saveFailed, loadTasks, loadDocs, setActive };
}

export type Workspace = ReturnType<typeof createWorkspace>;

/** When a task runs. A weekly task's days are drawn next to this, so it names only the time. */
export function scheduleText(schedule: Schedule | null) {
  if (!schedule) return "";
  const time = schedule.time ?? "";
  if (schedule.kind === "weekly") return time;
  if (schedule.kind === "monthly") return t("schedule.monthly", { day: schedule.dayOfMonth ?? "", time });
  if (schedule.kind === "once") {
    // Wall time in the task's own time zone, so format it without moving it.
    const at = new Date(`${(schedule.at ?? "").slice(0, 16)}Z`);
    return Number.isNaN(at.getTime()) ? "" : t("schedule.once", {
      at: at.toLocaleString(locale(), { timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    });
  }
  const minutes = schedule.everyMinutes ?? 0;
  return minutes % 60 === 0 ? t("schedule.hours", { count: minutes / 60 }) : t("schedule.minutes", { count: minutes });
}

/** One letter per day from Monday, in the app's language. */
export const weekdayInitials = () => [1, 2, 3, 4, 5, 6, 7].map((day) =>
  new Intl.DateTimeFormat(locale(), { weekday: "narrow", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, day))));

export const dayText = (iso: string) => new Date(iso).toLocaleDateString(locale(), { month: "short", day: "numeric" });
