import { cleanup, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { Goal, GoalList } from "../../../packages/protocol/src/api";
import { momentText } from "./clock";
import { Badge, Failed, lined, Listing, Nothing, Screen, Skeleton, type Tone } from "./page-parts";
import { get, me, openLink, teamPath, whileOpen } from "./session";
import { Icon, RIPPLE, wide, type Back } from "./ui";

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
  const about = (goal: Goal) => [
    goal.mine ? null : t("goals.owner", { name: goal.owner.name }),
    goal.steps.total ? t("goals.steps", goal.steps) : null,
    goal.state === "active" && goal.nextCheckAt ? t("goals.check", { when: momentText(goal.nextCheckAt) }) : null,
    goal.endedAt ? t("goals.ended", { when: momentText(goal.endedAt) }) : null,
  ].filter((text) => text !== null);
  const open = (goal: Goal) => openLink(`/goals/${goal.id}?${new URLSearchParams({ org: me()?.orgId ?? "" })}`);
  return (
    <Screen testID="goals" title={t("goals.title")} back={props.back}>
      <View class={wide() ? "pt-7" : "pt-4"}>
        <If when={goals.list()} else={<If when={goals.failed()} else={<Skeleton />}><Failed onRetry={() => void goals.load()} /></If>}>
          {(list) => (
            <If when={list().length} else={<Nothing title={t("goals.empty")} about={t("goals.empty_about")} />}>
              <Listing>
                <Each of={list()} key={(goal) => goal.id}>
                  {(goal, index) => (
                    <Button testID="goal" onPress={() => open(goal())} android={RIPPLE} class={`min-h-[73px] flex-row items-center gap-3.5 px-5 py-3 hover:bg-muted/50 active:bg-muted focus-visible:ring-2 focus-visible:ring-link ${lined(index())}`}>
                      <View class="shrink flex-1 gap-[5px]">
                        <Text class={`font-medium text-foreground ${wide() ? "text-sm leading-[21px]" : "text-base leading-[22px]"}`}>{goal().title}</Text>
                        <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
                          <Badge text={t(goal().state === "waiting" && !goal().mine ? "goals.waiting_other" : `goals.${goal().state}`)} tone={TONES[goal().state]} />
                          <Each of={about(goal())}>{(text) => <Text class="text-[13px] leading-5 text-muted-foreground">{text()}</Text>}</Each>
                        </View>
                        <If when={goal().state === "waiting" && goal().waitingFor}><Text class="text-[13px] leading-5 text-foreground">{goal().waitingFor}</Text></If>
                      </View>
                      <Icon name="chevronRight" size={16} class="tint-muted-foreground" />
                    </Button>
                  )}
                </Each>
              </Listing>
            </If>
          )}
        </If>
      </View>
    </Screen>
  );
}
