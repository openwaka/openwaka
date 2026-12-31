import { signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Badge, Button as Do } from "nsh-ui";

import type { SkillList } from "../../../packages/protocol/src/api";
import { PartIcon } from "./page-parts";
import { named, Nothing, roomy, Section, small, WaitingRows } from "./places-ui";
import { createPull } from "./pull";
import { get, openLink, teamPath, webPage } from "./session";
import { Card, dense, divided, FOCUS_IN, Page, RIPPLE, ROW, SearchField, WITHIN, type Back } from "./ui";

type Skill = { name: string; description: string; enabled: boolean; managed: boolean };

/** Names of file formats and the like, which nobody writes as words. */
const SHORT = ["ai", "api", "crm", "csv", "docx", "html", "kpi", "ocr", "pdf", "pptx", "seo", "sql", "xlsx"];
/** `weekly-sales-report` as "Weekly sales report", as the web console has it, and `pdf` as "PDF". */
const nameText = (name: string) => {
  const words = name.split(/[-_]+/).filter(Boolean).map((word) => SHORT.includes(word.toLowerCase()) ? word.toUpperCase() : word).join(" ");
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

function SkillRow(props: { skill: Skill; first: boolean; onAsk: (text: string) => void }) {
  const see = () => openLink(webPage(`/skills/${encodeURIComponent(props.skill.name)}${props.skill.managed ? "?source=managed" : ""}`));
  const words = () => (
    <>
      <View class="flex-row items-center gap-2">
        <Text class={`shrink truncate text-foreground ${named()}`}>{nameText(props.skill.name)}</Text>
        <If when={!props.skill.enabled}><Badge variant="secondary">{t("skills.off")}</Badge></If>
      </View>
      <Text class={`truncate text-muted-foreground ${small()}`}>{props.skill.description}</Text>
    </>
  );
  const look = () => `min-w-0 shrink flex-1 justify-center self-stretch py-2.5 ${dense() ? ROW : "min-h-[62px]"} ${roomy() ? "px-5" : "px-4"}`;
  return (
    <View testID="skill" class={`flex-row items-center ${props.skill.enabled ? "hover:bg-row-hover" : ""} ${divided(props.first ? 0 : 1)}`}>
      {/* Setall cannot use a skill that is off, so a press on it does nothing. */}
      <If when={props.skill.enabled} else={<View class={look()}>{words()}</View>}>
        <Button onPress={() => props.onAsk(`/${props.skill.name} `)} class={`active:bg-muted ${FOCUS_IN} ${look()}`}>{words()}</Button>
      </If>
      {/* It leads out of the app, which the arrow says. */}
      <If
        when={dense()}
        else={
          <Button accessibilityLabel={`${t("skills.see")} ${nameText(props.skill.name)}`} accessibilityHint={t("nav.on_web")} onPress={see} android={RIPPLE} class="min-h-12 flex-row items-center gap-1 self-stretch px-4 active:bg-muted focus-visible:ring-2 focus-visible:ring-link">
            <Text class="text-[15px] font-semibold text-link">{t("skills.see")}</Text>
            <PartIcon name="arrowUpRight" size={16} class="tint-link" />
          </Button>
        }
      >
        <View class="pr-3">
          <Do variant="ghost" size="sm" accessibilityLabel={`${t("skills.see")} ${nameText(props.skill.name)}`} accessibilityHint={t("nav.on_web")} onPress={see} class={`gap-1 ${WITHIN}`}>
            {t("skills.see")}
            <PartIcon name="arrowUpRight" size={14} class="tint-muted-foreground" />
          </Do>
        </View>
      </If>
    </View>
  );
}

/** What Setall knows how to do for this team. A press starts a message that uses the skill, and what a skill says is on the web. */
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
  // Setall uses the team's skill of the same name, which is in the list already.
  const provided = () => find(list()?.managed.filter(({ shadowed }) => !shadowed).map((skill) => ({ ...skill, managed: true })) ?? []);
  const field = (look: string) => <SearchField testID="skill-search" label={t("skills.search")} value={query()} onChange={query.set} class={look} />;
  const rows = (skills: () => Skill[]) => <Card><Each of={skills()} key={(skill) => skill.name}>{(skill, index) => <SkillRow skill={skill()} first={!index()} onAsk={props.onAsk} />}</Each></Card>;
  return (
    <Page testID="skills" back={props.back} title={t("skills.title")} note={t("skills.about")} actions={roomy() ? field("w-60 shrink") : undefined} pull={pull}>
      <If when={!roomy()}>{field("mt-5")}</If>
      <If when={list()} else={<View class={dense() ? "" : "pt-4"}><If when={failed()} else={<WaitingRows />}><Nothing text={t("common.load_failed")} onRetry={() => void load()} /></If></View>}>
        <If when={team().length + provided().length} else={<View class={dense() ? "" : "pt-4"}><Nothing text={t(query().trim() ? "skills.no_match" : "skills.empty")} /></View>}>
          <If when={team().length}><Section first testID="team-skills" title={t("apps.team")}>{rows(team)}</Section></If>
          <If when={provided().length}><Section first={!team().length} testID="provided-skills" title={t("skills.provided")}>{rows(provided)}</Section></If>
        </If>
      </If>
    </Page>
  );
}
