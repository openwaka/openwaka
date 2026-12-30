import { signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { SkillList } from "../../../packages/protocol/src/api";
import { Act, Box, Nothing, PlacePage, Search, Section, Skeleton } from "./places-ui";
import { get, openLink, teamPath } from "./session";
import { divided, wide, type Back } from "./ui";

type Skill = { name: string; description: string; enabled: boolean; managed: boolean };

/** `weekly-sales-report` as "Weekly sales report", as the web console has it. */
const nameText = (name: string) => {
  const words = name.split(/[-_]+/).filter(Boolean).join(" ");
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

function SkillRow(props: { skill: Skill; first: boolean; onAsk: (text: string) => void }) {
  const see = () => openLink(`/skills/${encodeURIComponent(props.skill.name)}${props.skill.managed ? "?source=managed" : ""}`);
  // Waka cannot use a skill that is off, so that one only shows what it is.
  const open = () => props.skill.enabled ? props.onAsk(`/${props.skill.name} `) : see();
  return (
    <View testID="skill" class={`flex-row items-center ${divided(props.first ? 0 : 1)}`}>
      <Button onPress={open} class={`min-h-[62px] min-w-0 shrink flex-1 justify-center py-2.5 active:bg-muted hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link ${wide() ? "px-5" : "px-4"}`}>
        <View class="flex-row items-center gap-2">
          <Text class="shrink truncate text-sm font-medium leading-5 text-foreground">{nameText(props.skill.name)}</Text>
          <If when={!props.skill.enabled}><Text class="rounded-[5px] bg-muted px-1.5 text-xs font-medium leading-5 text-muted-foreground">{t("skills.off")}</Text></If>
        </View>
        <Text class="truncate text-[13px] leading-5 text-muted-foreground">{props.skill.description}</Text>
      </Button>
      <View class="pr-2"><Act look="plain" label={t("skills.see")} about={nameText(props.skill.name)} onPress={see} /></View>
    </View>
  );
}

/** What Waka knows how to do for this team. A press starts a message that uses the skill, and what a skill says is on the web. */
export function SkillsPage(props: { back?: Back | null; onAsk: (text: string) => void }) {
  const list = signal<SkillList | null>(null);
  const failed = signal(false);
  const query = signal("");
  async function load() {
    failed.set(false);
    const read = await teamPath("skills").then((path) => get<SkillList>(path)).catch(() => null);
    if (read) list.set(read);
    else failed.set(true);
  }
  void load();
  const find = (skills: Skill[]) => skills.filter(({ name, description }) => [name, nameText(name), description].join(" ").toLowerCase().includes(query().trim().toLowerCase()));
  const team = () => find(list()?.skills.map((skill) => ({ ...skill, managed: false })) ?? []);
  // Waka uses the team's skill of the same name, which is in the list already.
  const provided = () => find(list()?.managed.filter(({ shadowed }) => !shadowed).map((skill) => ({ ...skill, managed: true })) ?? []);
  const rows = (skills: () => Skill[]) => <Box><Each of={skills()} key={(skill) => skill.name}>{(skill, index) => <SkillRow skill={skill()} first={!index()} onAsk={props.onAsk} />}</Each></Box>;
  return (
    <PlacePage testID="skills" back={props.back} title={t("skills.title")} note={t("skills.about")}>
      <Search testID="skill-search" label={t("skills.search")} value={query()} onChange={query.set} class={wide() ? "mt-7 w-80" : "mt-5"} />
      <If when={list()} else={<View class="pt-4"><If when={failed()} else={<Skeleton />}><Nothing text={t("common.load_failed")} onRetry={() => void load()} /></If></View>}>
        <If when={team().length + provided().length} else={<View class="pt-4"><Nothing text={t(query().trim() ? "skills.no_match" : "skills.empty")} /></View>}>
          <If when={team().length}><Section testID="team-skills" title={t("apps.team")}>{rows(team)}</Section></If>
          <If when={provided().length}><Section testID="provided-skills" title={t("skills.provided")}>{rows(provided)}</Section></If>
        </If>
      </If>
    </PlacePage>
  );
}
