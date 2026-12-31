import type { Locale } from "./locale";
import { isGalleryManagedSkill, showcaseForSkill, skillTitle, sortShowcaseCards, type SkillShowcaseCard } from "./skill-showcase";
import { sortSkillPaths } from "./skills-model";
import type { SkillsList } from "./use-skills";

export type DirectorySkill = {
  name: string;
  title: string;
  description: string;
  enabled: boolean;
  paths: readonly string[];
  reads?: number;
  plugin?: { id: string; name: string };
  card?: SkillShowcaseCard;
};

type Installed = {
  id: string; name: string; displayName?: string; enabled: boolean; removing?: boolean;
  skills: { name: string; description: string }[];
};

/** Keep each origin separate. Only the team's folders have counters in the Skills response. */
export function directorySkills(list: SkillsList, installed: Installed[], locale: Locale, admin: boolean) {
  const recent = new Map(admin ? list.recent.map(item => [item.name, item.count]) : []);
  const team: DirectorySkill[] = list.skills.map(skill => ({
    ...skill, title: skillTitle(skill.name, "team", locale), reads: recent.get(skill.name),
  }));
  const plugins: DirectorySkill[] = installed.flatMap(item => item.skills.map(skill => ({
    ...skill, title: skill.name, paths: [], enabled: item.enabled && !item.removing,
    plugin: { id: item.id, name: item.displayName?.trim() || item.name },
  })));
  const available = list.managed.filter(item => isGalleryManagedSkill(item.name));
  const packages = new Map(available.map(item => [item.name, item]));
  const managed: DirectorySkill[] = sortShowcaseCards(available.map(item =>
    showcaseForSkill({ ...item, filesCount: item.files.length, source: "managed" }, locale),
  )).map(card => {
    const skill = packages.get(card.name)!;
    return { ...skill, title: card.title, paths: skill.files, card };
  });
  return { team, plugins, managed };
}

/** A match in a title never turns all the other files into hits. */
export function findSkills(items: DirectorySkill[], query: string) {
  const needle = query.trim().toLowerCase();
  return items.flatMap(item => {
    const matches = (text: string) => text.toLowerCase().includes(needle);
    const paths = needle ? sortSkillPaths(item.paths.filter(matches)) : [];
    return !needle || paths.length || [item.name, item.title, item.description, item.card?.tagline ?? "", item.plugin?.name ?? ""].some(matches)
      ? [{ ...item, paths }] : [];
  });
}
