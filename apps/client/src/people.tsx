import { batch, Image, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { InviteLink, MemberList, SlackInvitations, SlackPeople, SlackPerson } from "../../../packages/protocol/src/api";
import slackLogo from "../assets/slack.svg";
import { ServiceTile } from "./services";
import { api, get, isAdmin, me, serverUrl, teamPath } from "./session";
import { createCopy } from "./slack";
import { Blank, Card, Chip, Cta, divided, Face, Icon, Mark, Page, Panel, panelHeight, SearchField, TextButton, tickBox, Trouble, Waiting, type Back } from "./ui";
import type { Scheduled } from "./updates";

/** One request invites at most this many people. */
const AT_ONCE = 100;
/** Slack advises against writing to a whole company at once, so the first message goes to a few. */
const FEW = 5;

/** Someone of the team or of its Slack workspace. */
type Person = Pick<SlackPerson, "id" | "name" | "image">;

/** Who is on the team, and with Slack also who could be. Only an admin may see and invite the others. */
export function createPeople(hasSlack: () => boolean) {
  const slack = signal<SlackPeople | null>(null);
  const members = signal<MemberList["members"] | null>(null);
  const failed = signal(false);

  async function load() {
    const [team, workspace] = await Promise.all([
      teamPath("members").then((path) => get<MemberList>(path)).catch(() => null),
      hasSlack() && isAdmin() ? teamPath("channels/slack/people").then((path) => get<SlackPeople>(path)).catch(() => null) : null,
    ]);
    batch(() => {
      if (team) members.set(team.members);
      if (workspace) slack.set(workspace);
      failed.set(!team);
    });
  }

  const at = (state: SlackPerson["state"]) => slack()?.people.filter((person) => person.state === state) ?? [];
  /** Everyone on the team, the member included. */
  const here = (): Person[] => members()?.map(({ id, user }) => ({ id, name: user.name, image: null })) ?? [];

  /** How many got a message from Waka, and how many did not. */
  async function invite(ids: string[]) {
    const result = { sent: 0, failed: 0 };
    for (let start = 0; start < ids.length; start += AT_ONCE) {
      const some = ids.slice(start, start + AT_ONCE);
      const response = await teamPath("channels/slack/people").then((path) => api(path, { method: "POST", body: { ids: some } })).catch(() => null);
      const answer = response?.ok ? await response.json() as SlackInvitations : { sent: [], failed: some };
      result.sent += answer.sent.length;
      result.failed += answer.failed.length;
    }
    await load();
    return result;
  }

  return { slack, members, failed, load, at, here, invite };
}

export type People = ReturnType<typeof createPeople>;

const firstNames = (people: Person[], count: number) => people.slice(0, count).map(({ name }) => name.split(/\s+/)[0]);
/** "Mia, Leo and 3 more" */
function namesText(people: Person[], count = 2) {
  const names = firstNames(people, people.length === count + 1 ? count + 1 : count);
  const rest = people.length - names.length;
  return rest > 0 ? t("people.and_more", { names: names.join(t("common.list")), count: rest }) : names.join(t("common.list"));
}
/** "Invite 40 more people" */
export const moreText = (count: number) => count === 1 ? t("people.more_one") : t("people.more", { count });
export const peopleText = (count: number) => t(count === 1 ? "where.person" : "where.people", { count });

/** People to look through, and with `chosen` to choose from. */
function PeoplePanel(props: { open: boolean; title: string; people: Person[]; chosen?: string[]; onChange?: (ids: string[]) => void; onClose: () => void }) {
  const query = signal("");
  const found = () => props.people.filter(({ name }) => name.toLowerCase().includes(query().trim().toLowerCase()));
  const line = (person: Person) => (
    <View class="shrink flex-1 flex-row items-center gap-3">
      <Face name={person.name} image={person.image} size={32} />
      <Text class="shrink flex-1 text-base text-foreground">{person.name}</Text>
    </View>
  );
  return (
    <Panel open={props.open} title={props.title} note={props.chosen ? undefined : peopleText(props.people.length)} onClose={props.onClose}>
      <View class="px-4 pt-4"><SearchField label={t("people.search")} value={query()} onChange={query.set} class="h-12 rounded-[14px]" /></View>
      <Scroll style={{ maxHeight: panelHeight() }} contentClass="px-6 pt-2" keyboardShouldPersistTaps="handled">
        <Each of={found()} key={(person) => person.id}>
          {(person) => (
            <If when={props.chosen} else={<View class="min-h-[52px] flex-row items-center">{line(person())}</View>}>
              {(chosen) => (
                <Checkbox
                  checked={chosen().includes(person().id)}
                  onChange={({ checked }) => { Haptics.selection(); props.onChange?.(checked ? [...chosen(), person().id] : chosen().filter((id) => id !== person().id)); }}
                  class="min-h-[52px] flex-row-reverse items-center gap-3"
                  indicatorClass={tickBox}
                  indicator={<If when={chosen().includes(person().id)}><Icon name="check" size={15} class="tint-white" /></If>}
                >
                  {line(person())}
                </Checkbox>
              )}
            </If>
          )}
        </Each>
      </Scroll>
      <If when={props.chosen}>{(chosen) => <View class="px-4 pt-3"><Cta label={t("people.done", { people: peopleText(chosen().length) })} disabled={!chosen().length} onPress={props.onClose} /></View>}</If>
    </Panel>
  );
}

/** What just worked, above the question that follows it. */
function Done(props: { lead: () => import("nsh").JSX.Element; title: string; note: string }) {
  return (
    <View class="mb-5 flex-row items-center gap-3 rounded-[20px] bg-pale/60 p-3.5 pr-4">
      {props.lead()}
      <View class="shrink flex-1">
        <Text class="text-base font-semibold leading-[22px] text-foreground">{props.title}</Text>
        <Text class="text-sm leading-5 text-muted-foreground">{props.note}</Text>
      </View>
      <Icon name="check" size={20} class="tint-success" />
    </View>
  );
}

/** Invites the people of the Slack workspace: whom, and what each of them reads. */
export function InvitePage(props: { back?: Back | null; people: People; scheduled?: Scheduled | null; onDone: () => void }) {
  const { people } = props;
  const fresh = () => people.at("new");
  const invited = () => people.at("joined").length + people.at("invited").length;
  /** The first message goes to a few, and everyone else can come later. */
  const first = () => !invited();
  const chosen = signal<string[] | null>(null);
  const picked = () => (chosen() ?? fresh().slice(0, first() ? FEW : undefined).map(({ id }) => id)).filter((id) => fresh().some((person) => person.id === id));
  const choosing = signal(false);
  const busy = signal(false);
  const failed = signal(0);
  void people.load();

  async function send(ids: string[]) {
    if (busy() || !ids.length) return;
    busy.set(true);
    const result = await people.invite(ids);
    batch(() => { busy.set(false); failed.set(result.failed); chosen.set(null); });
    Haptics.notification(result.failed ? "error" : "success");
    if (!result.failed) props.onDone();
  }

  return (
    <Page
      narrow
      testID="invite"
      back={props.back}
      foot={
        <>
          <Trouble class="pb-1 text-center" text={failed() ? t("people.failed", { people: peopleText(failed()) }) : null} />
          <If when={picked().length}>
            <Cta label={t("people.send", { people: peopleText(picked().length) })} disabled={busy()} onPress={() => void send(picked())} />
            <If when={first() && fresh().length > picked().length}><Cta look="pale" label={t("people.send_all", { count: fresh().length })} disabled={busy()} onPress={() => void send(fresh().map(({ id }) => id))} /></If>
          </If>
          <Cta look="plain" label={t(people.slack() && !fresh().length ? "common.done" : first() ? "people.skip" : "update.not_now")} onPress={props.onDone} />
        </>
      }
    >
      <View class="pt-3">
        <If
          when={props.scheduled}
          else={<If when={people.at("joined").length}><Done lead={() => <Mark size={40} />} title={t("people.joined", { count: people.at("joined").length, all: invited() })} note={namesText(people.at("joined"), 3)} /></If>}
        >
          {(scheduled) => <Done lead={() => <ServiceTile service={scheduled().service} size={40} />} title={scheduled().headline} note={scheduled().note} />}
        </If>
        <Text role="header" class="text-pretty text-[30px] font-bold leading-9 text-foreground">{t(first() ? "people.invite" : "people.invite_rest")}</Text>
        <Text class="pt-1.5 text-pretty text-base leading-6 text-muted-foreground">{t("people.invite_about")}</Text>
        <If when={people.slack()} else={<Waiting class="py-6" />}>
          {(slack) => (
            <If when={fresh().length} else={<Blank text={t("people.nobody")} />}>
              <Card class="mt-5">
                <Button onPress={() => choosing.set(true)} class="min-h-[66px] flex-row items-center gap-3.5 px-4 py-2.5 active:bg-muted hover:bg-muted/60">
                  <View accessibilityElementsHidden class="flex-row">
                    <Each of={fresh().filter(({ id }) => picked().includes(id)).slice(0, 3)} key={(person) => person.id}>
                      {(person, index) => <View class="rounded-[11px] border-2 border-card" style={{ marginLeft: index() ? -8 : 0 }}><Face name={person().name} image={person().image} size={32} /></View>}
                    </Each>
                  </View>
                  <View class="shrink flex-1">
                    <Text class="text-base font-semibold leading-[22px] text-foreground">{peopleText(picked().length)}</Text>
                    <Text class="text-sm leading-5 text-muted-foreground">{namesText(fresh().filter(({ id }) => picked().includes(id)))}</Text>
                  </View>
                  <Icon name="chevronRight" size={18} class="tint-muted-foreground" />
                </Button>
              </Card>
              <View class="mt-3.5 rounded-[20px] bg-muted px-4 pb-4 pt-3">
                <View class="flex-row items-center gap-2 border-b border-border pb-2.5">
                  <Image src={slackLogo} style={{ width: 16, height: 16 }} />
                  <Text class="shrink text-[13px] font-medium leading-[18px] text-muted-foreground">{t("people.preview")}</Text>
                </View>
                <View class="flex-row gap-3 pt-3">
                  <Mark size={38} />
                  <View class="shrink flex-1">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-base font-bold leading-[22px] text-foreground">Waka</Text>
                      <Text maxFontSizeMultiplier={1.2} class="rounded-[5px] bg-accent px-1.5 text-[11px] font-semibold leading-[17px] text-muted-foreground">AGENT</Text>
                    </View>
                    <Text class="text-[13px] leading-[18px] text-muted-foreground">{t("people.for", { name: me()?.user?.name ?? "" })}</Text>
                    <Text class="select-text pt-1 text-pretty text-[15px] leading-[22px] text-foreground">{slack().message}</Text>
                  </View>
                </View>
              </View>
            </If>
          )}
        </If>
      </View>
      <PeoplePanel open={choosing()} title={t("people.who")} people={fresh()} chosen={picked()} onChange={chosen.set} onClose={() => choosing.set(false)} />
    </Page>
  );
}

/** The dots stand for at most this many people. In a larger team one dot stands for several. */
const DOTS = 45;
/** The dot of someone who got an invitation. */
const INVITED = "bg-[#b3b9f0] dark:bg-[#4a56a6]";

/** One group of the team, with its first people behind a press. */
function Group(props: { color: string; title: string; people: Person[]; first?: boolean; action?: { label: string; onPress: () => void }; onAll: () => void }) {
  const open = signal(false);
  const FIRST = 6;
  const shown = () => props.people.length > FIRST ? props.people.slice(0, FIRST - 1) : props.people;
  return (
    <View class={divided(props.first ? 0 : 1)}>
      <View class="flex-row items-center pr-4">
        <Button expanded={open()} onPress={() => open.update((now) => !now)} class="min-h-[60px] flex-1 flex-row items-center gap-3 px-4 py-2 active:bg-muted hover:bg-muted/60">
          <View class={`h-3.5 w-3.5 rounded-[5px] ${props.color}`} />
          <View class="shrink flex-1">
            <Text class="text-base font-semibold leading-[22px] text-foreground">{props.title}<Text class="font-normal text-muted-foreground">{`  ${props.people.length}`}</Text></Text>
            <Text class="text-sm leading-5 text-muted-foreground">{namesText(props.people)}</Text>
          </View>
          <Icon name={open() ? "chevronDown" : "chevronRight"} size={18} class="tint-muted-foreground" />
        </Button>
        <If when={props.action}>{(action) => <Chip label={action().label} onPress={action().onPress} />}</If>
      </View>
      <If when={open()}>
        <View class="flex-row flex-wrap gap-y-2.5 pb-4 pl-[42px] pr-4">
          <Each of={shown()} key={(person) => person.id}>
            {(person) => (
              <View class="w-1/2 flex-row items-center gap-2.5 pr-2">
                <Face name={person().name} image={person().image} size={32} />
                <Text class="shrink truncate text-base text-foreground">{person().name.split(/\s+/)[0]}</Text>
              </View>
            )}
          </Each>
          <If when={shown().length < props.people.length}>
            <View class="w-1/2 flex-row items-center"><TextButton label={t("people.see_all")} about={props.title} onPress={props.onAll} /></View>
          </If>
        </View>
      </If>
    </View>
  );
}

/** Who is on the team, and who of its Slack workspace is not yet. */
export function TeamPage(props: { back?: Back | null; people: People; onInvite: () => void }) {
  const { people } = props;
  const all = signal<{ title: string; people: Person[] } | null>(null);
  const invited = () => people.at("invited");
  const fresh = () => people.at("new");
  const total = () => people.here().length + invited().length + fresh().length;
  const dots = () => {
    const scale = Math.min(1, DOTS / Math.max(1, total()));
    const part = (count: number, color: string) => Array.from({ length: Math.round(count * scale) }, () => color);
    return [...part(people.here().length, "bg-primary"), ...part(invited().length, INVITED), ...part(fresh().length, "bg-accent")];
  };
  /** A team without Slack hands out a link. */
  const token = signal<string | null>(null);
  const link = createCopy(() => serverUrl(`/join/${token() ?? ""}`));
  const failed = signal(false);
  async function copyLink() {
    failed.set(false);
    const path = await teamPath("invite-link");
    const current = token() ?? (await get<InviteLink>(path).catch(() => null))?.token
      ?? await api(path, { method: "POST" }).then(async (response) => response.ok ? (await response.json() as InviteLink).token : null).catch(() => null);
    token.set(current);
    if (current) link.copy();
    else failed.set(true);
  }
  void people.load();
  return (
    <Page testID="team" narrow back={props.back} title={t("team.yours")}>
      <If when={people.members()} else={<If when={people.failed()} else={<Waiting class="py-6" />}><Blank text={t("common.load_failed")} onRetry={() => void people.load()} /></If>}>
        <Card class="mt-5">
          <View class="gap-3 px-4 pb-4 pt-3.5">
            <Text class="text-base font-semibold leading-[22px] text-foreground">{people.slack() ? t("people.joined", { count: people.here().length, all: total() }) : peopleText(people.here().length)}</Text>
            <View accessibilityElementsHidden class="flex-row flex-wrap gap-[7px]"><Each of={dots()} key="index">{(color) => <View class={`h-3.5 w-3.5 rounded-[5px] ${color()}`} />}</Each></View>
          </View>
          <View class="h-px bg-border" />
          <Group first color="bg-primary" title={t("people.here")} people={people.here()} onAll={() => all.set({ title: t("people.here"), people: people.here() })} />
          <If when={invited().length}><Group color={INVITED} title={t("people.waiting")} people={invited()} onAll={() => all.set({ title: t("people.waiting"), people: invited() })} /></If>
          <If when={fresh().length}>
            <Group color="bg-accent" title={t("people.new")} people={fresh()} action={{ label: t("people.invite_action"), onPress: props.onInvite }} onAll={() => all.set({ title: t("people.new"), people: fresh() })} />
          </If>
        </Card>
        <If when={isAdmin()}>
          <View class="items-start gap-2 px-1 pt-5">
            <TextButton label={t(link.copied() ? "common.copied" : "people.copy_link")} onPress={() => void copyLink()} />
            <Trouble text={failed() && t("common.load_failed")} />
          </View>
        </If>
      </If>
      <PeoplePanel open={all() !== null} title={all()?.title ?? ""} people={all()?.people ?? []} onClose={() => all.set(null)} />
    </Page>
  );
}
