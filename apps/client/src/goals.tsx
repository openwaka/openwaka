import { cleanup, signal, Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import { t } from "nsh/i18n";

import type { Goal, GoalList } from "../../../packages/protocol/src/api";
import { momentText } from "./clock";
import { PartIcon, State, type Tone } from "./page-parts";
import { Nothing, WaitingRows } from "./places-ui";
import { createPull } from "./pull";
import { get, me, openLink, teamPath, whileOpen } from "./session";
import { Blank, Card, dense, divided, FOCUS_IN, Page, RIPPLE, TAGGED_ROW, type Back } from "./ui";

const REFRESH_MS = 60_000;

/** What Waka works towards for the member, and what teammates share with them. */
export function createGoals() {
  const list = signal<Goal[] | null>(null);
  const failed = signal(false);
  let closed = false;
  async function load() {
    const next = await teamPath("goals").then((path) => get<GoalList>(path)).catch(() => null);
    if (closed) return;
    failed.set(!next);
    if (next) list.set(next.goals);
  }
  cleanup(() => { closed = true; });
  return { list, failed, load };
}

export type Goals = ReturnType<typeof createGoals>;

const TONES: Record<Goal["state"], Tone> = { active: "good", waiting: "calls", paused: "quiet", done: "quiet", stopped: "quiet" };

/** The goals, what each waits for, and when Waka looks at it next. The web console has the rest of a goal. */
export function GoalsPage(props: { back: Back | null; goals: Goals }) {
  const { goals } = props;
  whileOpen(REFRESH_MS, () => void goals.load());
  const pull = createPull(goals.load, () => goals.failed() && Boolean(goals.list()));
  const about = (goal: Goal) => [
    goal.mine ? null : t("goals.owner", { name: goal.owner.name }),
    goal.steps.total ? t("goals.steps", goal.steps) : null,
    goal.state === "active" && goal.nextCheckAt ? t("goals.check", { when: momentText(goal.nextCheckAt) }) : null,
    goal.endedAt ? t("goals.ended", { when: momentText(goal.endedAt) }) : null,
  ].filter((text) => text !== null);
  const open = (goal: Goal) => openLink(`/goals/${goal.id}?${new URLSearchParams({ org: me()?.orgId ?? "" })}`);
  const small = (color: string) => `${dense() ? "text-[13px]" : "text-sm"} leading-5 ${color}`;
  return (
    <Page testID="goals" title={t("goals.title")} back={props.back} pull={pull}>
      <View class={dense() ? "" : "pt-4"}>
        <If when={goals.list()} else={<If when={goals.failed()} else={<WaitingRows loose tagged />}><Blank text={t("common.load_failed")} onRetry={() => void goals.load()} /></If>}>
          {(list) => (
            <If when={list().length} else={<Nothing title={t("goals.empty")} about={t("goals.empty_about")} />}>
              <Card>
                <Each of={list()} key={(goal) => goal.id}>
                  {(goal, index) => (
                    <Press testID="goal" accessibilityHint={t("nav.on_web")} onPress={() => open(goal())} android={RIPPLE} class={`${dense() ? TAGGED_ROW : "min-h-[73px]"} flex-row items-center gap-3.5 px-5 py-2.5 hover:bg-row-hover active:bg-muted ${FOCUS_IN} ${divided(index())}`}>
                      <View class="shrink flex-1 gap-[5px]">
                        <Text class={`text-foreground ${dense() ? "text-sm font-medium leading-[21px]" : "text-base font-semibold leading-[22px]"}`}>{goal().title}</Text>
                        <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
                          <State text={t(goal().state === "waiting" && !goal().mine ? "goals.waiting_other" : `goals.${goal().state}`)} tone={TONES[goal().state]} />
                          <Each of={about(goal())}>{(text) => <Text class={`shrink ${small("text-muted-foreground")}`}>{text()}</Text>}</Each>
                        </View>
                        <If when={goal().state === "waiting" && goal().waitingFor}><Text class={small("text-foreground")}>{goal().waitingFor}</Text></If>
                      </View>
                      <PartIcon name="arrowUpRight" size={16} class="tint-muted-foreground" />
                    </Press>
                  )}
                </Each>
              </Card>
            </If>
          )}
        </If>
      </View>
    </Page>
  );
}
