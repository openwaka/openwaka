"use client";

import * as React from "react";

import type { SkillUsage, SkillDetail, SkillEntry } from "@/lib/api/skill-types";
import type { SkillSubmissionSummary } from "@/lib/api/skill-submission-types";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { loadErrorText, orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";
import { SKILL_FILE } from "@/lib/skills-model";

type Load<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "error"; error: string };

/** Reads one skills endpoint through the workbench data cache (lib/org-data.tsx): the last data first, refetched in the background. */
function useLoad<T>(resource: (orgId: string) => OrgResource, pick: (body: Record<string, unknown>) => T) {
  // The workbench's org, not the page-level provider: the skills sidebar reads the list from the shell, outside the page's providers.
  const { orgId } = useWorkbenchOrg();
  const result = useOrgResource(orgId ? resource(orgId) : null);
  const data = React.useMemo(() => (result.data ? pick(result.data) : undefined), [result.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const state: Load<T> = result.error
    ? { status: "error", error: loadErrorText(result.error) }
    : data !== undefined
      ? { status: "ready", data }
      : { status: "loading" };
  return { state, reload: result.reload };
}

export type ManagedEntry = { name: string; description: string; files: string[]; enabled: boolean; shadowed: boolean };
export type SkillsList = { skills: SkillEntry[]; managed: ManagedEntry[]; recent: SkillUsage[] };

/** The Skills page's data. */
export function useSkillsList() {
  return useLoad<SkillsList>(orgResources.skills, (body) => ({
    recent: Array.isArray(body.recent) ? body.recent as SkillUsage[] : [],
    managed: Array.isArray(body.managed) ? body.managed as ManagedEntry[] : [],
    skills: Array.isArray(body.skills) ? (body.skills as SkillEntry[]) : [],
  }));
}

/** The detail page's data. */
export function useSkillDetail(name: string) {
  return useLoad<SkillDetail>((orgId) => orgResources.skill(orgId, name), (body) => body as unknown as SkillDetail);
}

/** Members' drafts waiting for an admin; none for anyone else. */
export function useSkillSubmissions(isAdmin: boolean) {
  const { orgId } = useWorkbenchOrg();
  const { data } = useOrgResource(orgId && isAdmin ? orgResources.skillSubmissions(orgId) : null);
  return Array.isArray(data?.submissions) ? data.submissions as SkillSubmissionSummary[] : [];
}

/** The route parameter, which can still be URL-encoded. */
export function decodeSkillName(raw: string): string {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The skill's page, with the file open when it is not `SKILL.md`: `/skills/<name>?file=<path>`. */
export function skillHref(name: string, file?: string, managed = false): string {
  const base = `/skills/${encodeURIComponent(name)}`;
  const query = new URLSearchParams();
  if (managed) query.set("source", "managed");
  if (file && file !== SKILL_FILE) query.set("file", file);
  return query.size ? `${base}?${query}` : base;
}

/** In the preview, the overview and the original SKILL.md have separate destinations. */
export function skillFileHref(name: string, file: string, managed = false) {
  const href = skillHref(name, file, managed);
  return file === SKILL_FILE ? href + (managed ? "&" : "?") + "file=" + SKILL_FILE : href;
}

/** The skill a pathname shows (`/skills/<name>`), or null on the Skills home and on other pages. */
export function skillNameFromPath(pathname: string): string | null {
  const match = /^\/skills\/([^/]+)\/?$/.exec(pathname);
  return match ? decodeSkillName(match[1]!) : null;
}

export const isSkillsPath = (pathname: string) => pathname === "/skills" || pathname.startsWith("/skills/");

/** A plugin can use the same skill name as another installation or the team. */
export function pluginSkillHref(installation: string, name: string) {
  return skillHref(name) + "?" + new URLSearchParams({ source: "plugin", installation });
}
