import { Image, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Badge, Button as Do } from "nsh-ui";

import type { SkillList } from "../../../packages/protocol/src/api";
import arrowUpRight from "../assets/arrow-up-right.svg";
import { named, Nothing, roomy, Section, small, WaitingRows } from "./places-ui";
import { get, openLink, teamPath } from "./session";
import { Card, createPull, dense, divided, Page, RIPPLE, SearchField, type Back } from "./ui";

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
      <Button onPress={open} class={`min-h-[62px] min-w-0 shrink flex-1 justify-center py-2.5 active:bg-muted hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-link ${roomy() ? "px-5" : "px-4"}`}>
        <View class="flex-row items-center gap-2">
          <Text class={`shrink truncate text-foreground ${named()}`}>{nameText(props.skill.name)}</Text>
          <If when={!props.skill.enabled}><Badge variant="secondary">{t("skills.off")}</Badge></If>
        </View>
        <Text class={`truncate text-muted-foreground ${small()}`}>{props.skill.description}</Text>
      </Button>
      <If
        when={dense()}
        else={
          // It leads out of the app, which the arrow says.
          <Button accessibilityLabel={`${t("skills.see")} ${nameText(props.skill.name)}`} onPress={see} android={RIPPLE} class="min-h-12 flex-row items-center gap-1 self-stretch px-4 active:bg-muted focus-visible:ring-2 focus-visible:ring-link">
            <Text class="text-[15px] font-semibold text-link">{t("skills.see")}</Text>
            <Image src={arrowUpRight} class="tint-link" style={{ width: 16, height: 16 }} />
          </Button>
        }
      >
        <View class="pr-2"><Do variant="ghost" size="sm" accessibilityLabel={`${t("skills.see")} ${nameText(props.skill.name)}`} onPress={see}>{t("skills.see")}</Do></View>
      </If>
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
  const pull = createPull(load, () => failed() && Boolean(list()));
  const find = (skills: Skill[]) => skills.filter(({ name, description }) => [name, nameText(name), description].join(" ").toLowerCase().includes(query().trim().toLowerCase()));
  const team = () => find(list()?.skills.map((skill) => ({ ...skill, managed: false })) ?? []);
  // Waka uses the team's skill of the same name, which is in the list already.
  const provided = () => find(list()?.managed.filter(({ shadowed }) => !shadowed).map((skill) => ({ ...skill, managed: true })) ?? []);
  const rows = (skills: () => Skill[]) => <Card><Each of={skills()} key={(skill) => skill.name}>{(skill, index) => <SkillRow skill={skill()} first={!index()} onAsk={props.onAsk} />}</Each></Card>;
  return (
    <Page testID="skills" back={props.back} title={t("skills.title")} note={t("skills.about")} pull={pull}>
      <SearchField testID="skill-search" label={t("skills.search")} value={query()} onChange={query.set} class={roomy() ? "mt-7 w-full sm:w-80" : "mt-5"} />
      <If when={list()} else={<View class="pt-4"><If when={failed()} else={<WaitingRows />}><Nothing text={t("common.load_failed")} onRetry={() => void load()} /></If></View>}>
        <If when={team().length + provided().length} else={<View class="pt-4"><Nothing text={t(query().trim() ? "skills.no_match" : "skills.empty")} /></View>}>
          <If when={team().length}><Section testID="team-skills" title={t("apps.team")}>{rows(team)}</Section></If>
          <If when={provided().length}><Section testID="provided-skills" title={t("skills.provided")}>{rows(provided)}</Section></If>
        </If>
      </If>
    </Page>
  );
}
