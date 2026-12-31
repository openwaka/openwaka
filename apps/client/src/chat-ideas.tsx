import { signal, Text, View, windowSize } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { TemplateList } from "../../../packages/protocol/src/api";
import { aside, Glyph, named, sidebarWidth } from "./chat-parts";
import { get, teamPath } from "./session";
import { TextButton } from "./ui";

/** Something to begin with: what a press asks for, and what that takes. */
type Idea = { title: string; about: string; ask: string };

/** A narrow window has one under the other, and room for fewer. */
const narrow = () => windowSize().width - sidebarWidth() < 520;
const most = () => narrow() ? 3 : 4;
/** The names of the tools that a template can need, as their makers write them. */
const TOOLS: Record<string, string> = { slack: "Slack", gmail: "Gmail", linear: "Linear", github: "GitHub", google_calendar: "Google Calendar", hubspot: "HubSpot" };

/** What a member can begin with on a computer, over the composer of a conversation that has only just begun. `onSkills` opens everything Setall knows how to do. */
export function Ideas(props: { onAsk: (words: string) => void; onSkills?: () => void }) {
  const templates = signal<TemplateList["items"]>([]);
  // Two ideas need no tool and no server.
  void teamPath("automation-templates").then((path) => get<TemplateList>(path)).then(({ items }) => templates.set(items)).catch(() => null);
  const ideas = (): Idea[] => [
    { title: t("chat.idea"), about: t("chat.idea_about"), ask: t("chat.idea") },
    { title: t("job.idea"), about: t("chat.compare_about"), ask: t("job.idea_ask") },
    ...templates().map(({ title, summary, recommendedTools, setupPrompt }) => ({
      title, ask: setupPrompt,
      about: recommendedTools.length ? t("chat.uses", { tools: recommendedTools.map((tool) => TOOLS[tool] ?? tool).join(t("common.list")) }) : summary,
    })),
  ].slice(0, most());
  return (
    <View testID="ideas" class="gap-3">
      <View class="flex-row items-center justify-between gap-3">
        <Text role="header" class={`shrink text-muted-foreground ${aside()}`}>{t("chat.try")}</Text>
        <If when={props.onSkills}>{(open) => <TextButton label={t("chat.skills")} onPress={() => open()()} />}</If>
      </View>
      <View class={`grid gap-2 ${narrow() ? "grid-cols-1" : "grid-cols-2"}`}>
        <Each of={ideas()} key={({ title }) => title}>
          {(idea) => (
            <Button
              onPress={() => props.onAsk(idea().ask)}
              class="flex-row items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-row-hover active:bg-muted focus-visible:ring-2 focus-visible:ring-link"
            >
              <View class="shrink flex-1">
                <Text class={`truncate text-foreground ${named()}`}>{idea().title}</Text>
                <Text class={`truncate text-muted-foreground ${aside()}`}>{idea().about}</Text>
              </View>
              <Glyph name="arrowUpRight" size={16} class="tint-muted-foreground" />
            </Button>
          )}
        </Each>
      </View>
    </View>
  );
}
