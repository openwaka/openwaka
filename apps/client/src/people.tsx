import { batch, cleanup, Image, Scroll, signal, Text, View, type JSX } from "nsh";
import { Button, Checkbox } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { InviteLink, MemberList, SlackInvitations, SlackPeople, SlackPerson } from "../../../packages/protocol/src/api";
import slackLogo from "../assets/slack.svg";
import { Mark } from "./mark";
import { MembersPage } from "./members";
import { edge, inset, roomy } from "./places-ui";
import { createPull } from "./pull";
import { Logo } from "./services";
import { api, get, isAdmin, me, serverUrl, teamPath } from "./session";
import { createCopy } from "./slack";
import { Blank, Card, Chip, Cta, dense, divided, Face, Icon, onOpening, Page, Panel, panelHeight, SearchField, TextButton, tickBox, Trouble, Waiting, type Back } from "./ui";

/** One request writes to at most this many people. */
const AT_ONCE = 100;

/** How long the page with the invitations is there before it sends them. */
const SETTLE_MS = 600;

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
      if (workspace) slack.set({ groups: slack()?.groups, ...workspace });
      failed.set(!team);
    });
  }

  /** Reads the channels too, whose people can be chosen at once. They only make choosing faster, so nothing waits for them. */
  async function loadGroups() {
    if (slack()?.groups) return;
    const workspace = await teamPath("channels/slack/people?groups").then((path) => get<SlackPeople>(path)).catch(() => null);
    if (workspace) slack.set(workspace);
  }

  const at = (state: SlackPerson["state"]) => slack()?.people.filter((person) => person.state === state) ?? [];
  /** Everyone on the team, the member included. */
  const here = (): Person[] => members()?.map(({ id, user }) => ({ id, name: user.name, image: user.image })) ?? [];

  /** Has Setall write to people: an invitation, or once a reminder of it. Counts whom that reached. */
  async function write(ids: string[]) {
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

  return { slack, members, failed, load, loadGroups, at, here, write };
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

/** Chooses several people with one press, and takes them back with the next. */
function GroupChip(props: { label: string; ids: string[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const on = () => props.ids.every((id) => props.chosen.includes(id));
  const flip = () => {
    Haptics.selection();
    props.onChange(on() ? props.chosen.filter((id) => !props.ids.includes(id)) : [...new Set([...props.chosen, ...props.ids])]);
  };
  return (
    <Button role="checkbox" accessibilityState={{ checked: on() }} onPress={flip} class={`h-11 justify-center rounded-full px-4 focus-visible:ring-2 focus-visible:ring-link ${on() ? "bg-primary active:bg-primary-deep" : "bg-pale active:opacity-70"}`}>
      <Text maxFontSizeMultiplier={1.3} class={`text-[15px] font-semibold ${on() ? "text-primary-foreground" : "text-link"}`}>{props.label}</Text>
    </Button>
  );
}

/** People to look through, and with `chosen` to choose from: one by one, all of them, or those of a channel. */
function PeoplePanel(props: { open: boolean; title: string; people: Person[]; groups?: SlackPeople["groups"]; chosen?: string[]; onChange?: (ids: string[]) => void; onClose: () => void }) {
  const query = signal("");
  onOpening(() => props.open, () => query.set(""));
  const found = () => props.people.filter(({ name }) => name.toLowerCase().includes(query().trim().toLowerCase()));
  const ids = () => props.people.map(({ id }) => id);
  const groups = () => props.groups?.map(({ id, name, people }) => ({ id, name, ids: people.filter((person) => ids().includes(person)) })).filter((group) => group.ids.length > 1 && group.ids.length < ids().length) ?? [];
  const change = (next: string[]) => props.onChange?.(next);
  const line = (person: Person) => (
    <View class="shrink flex-1 flex-row items-center gap-3">
      <Face name={person.name} image={person.image} size={32} />
      <Text class="shrink flex-1 text-base text-foreground">{person.name}</Text>
    </View>
  );
  return (
    <Panel open={props.open} title={props.title} note={props.chosen ? undefined : peopleText(props.people.length)} onClose={props.onClose}>
      <View class={`pt-4 ${edge()}`}><SearchField label={t("people.search")} value={query()} onChange={query.set} class="h-12 rounded-[14px]" /></View>
      <If when={props.chosen}>
        {(chosen) => (
          <Scroll horizontal scrollbar={false} contentClass={`flex-row gap-2 pt-3 ${edge()}`} keyboardShouldPersistTaps="handled">
            <GroupChip label={t("people.all", { count: ids().length })} ids={ids()} chosen={chosen()} onChange={change} />
            <Each of={groups()} key={(group) => group.id}>{(group) => <GroupChip label={`#${group().name} ${group().ids.length}`} ids={group().ids} chosen={chosen()} onChange={change} />}</Each>
          </Scroll>
        )}
      </If>
      <Scroll style={{ maxHeight: panelHeight() }} contentClass={`pt-2 ${inset()}`} keyboardShouldPersistTaps="handled">
        <Each of={found()} key={(person) => person.id}>
          {(person) => (
            <If when={props.chosen} else={<View class="min-h-[52px] flex-row items-center">{line(person())}</View>}>
              {(chosen) => (
                <Checkbox
                  checked={chosen().includes(person().id)}
                  onChange={({ checked }) => { Haptics.selection(); change(checked ? [...chosen(), person().id] : chosen().filter((id) => id !== person().id)); }}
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
      <If when={props.chosen}>{(chosen) => <View class={`pt-3 ${edge()}`}><Cta label={chosen().length ? t("people.done", { people: peopleText(chosen().length) }) : t("common.done")} onPress={props.onClose} /></View>}</If>
    </Panel>
  );
}

/** What Setall writes to each person, as they see it in Slack. */
function MessagePanel(props: { open: boolean; text: string; onClose: () => void }) {
  return (
    <Panel open={props.open} title={t("people.preview")} onClose={props.onClose}>
      <View class="mx-4 mt-4 flex-row gap-3 rounded-[20px] bg-muted p-4">
        <Mark size={38} />
        <View class="shrink flex-1">
          <View class="flex-row items-center gap-2">
            <Text class="text-base font-bold leading-[22px] text-foreground">Setall</Text>
            <Text maxFontSizeMultiplier={1.2} class="rounded-[5px] bg-accent px-1.5 text-[11px] font-semibold leading-[17px] text-muted-foreground">AGENT</Text>
            <Image src={slackLogo} style={{ width: 16, height: 16 }} />
          </View>
          <Text class="text-[13px] leading-[18px] text-muted-foreground">{t("people.for", { name: me()?.user?.name ?? "" })}</Text>
          <Text class="select-text pt-1 text-pretty text-[15px] leading-[22px] text-foreground">{props.text}</Text>
        </View>
      </View>
    </Panel>
  );
}

/** What Setall does for parts of a team, each with the service it works in. */
const WORK = [["ads", "googleads"], ["deals", "hubspot"], ["reviews", "github"], ["meetings", "googlecalendar"]] as const;

/** Invites people. A computer has a dialog for it over the members, and a page only after the member's first report. */
export function InvitePage(props: { back?: Back | null; people: People; begins?: boolean; onDone: () => void }) {
  return <If when={roomy() && !props.begins} else={<SlackInvitePage {...props} />}><MembersPage inviting back={props.back} people={props.people} /></If>;
}

/** Invites people of the Slack workspace. `begins` says that it follows the member's first report. Everyone is chosen at first, and the admin can leave people out. */
function SlackInvitePage(props: { back?: Back | null; people: People; begins?: boolean; onDone: () => void }) {
  const { people } = props;
  const fresh = () => people.at("new");
  const joined = () => people.at("joined");
  const invited = () => joined().length + people.at("invited").length;
  /** Null until the admin chooses: everyone. */
  const chosen = signal<string[] | null>(null);
  const picked = () => fresh().filter(({ id }) => chosen()?.includes(id) ?? true);
  const everyone = () => picked().length > 1 && picked().length === fresh().length;
  const shown = () => picked().length ? picked() : fresh();
  const panel = signal<"people" | "message" | null>(null);
  const close = () => panel.set(null);
  const busy = signal(false);
  const failed = signal(0);
  // A second press meant for the page before this one must not write to a whole team.
  const settled = signal(false);
  const timer = setTimeout(() => settled.set(true), SETTLE_MS);
  cleanup(() => clearTimeout(timer));
  void people.load();

  const choose = () => { panel.set("people"); void people.loadGroups(); };

  /** Whoever it did not reach is still chosen, for another try. */
  async function send() {
    if (busy() || !settled()) return;
    busy.set(true);
    const result = await people.write(picked().map(({ id }) => id));
    batch(() => { busy.set(false); failed.set(result.failed); });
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
          <If when={fresh().length}>
            <View class="flex-row flex-wrap items-center justify-center gap-x-2 pb-1">
              <Text class="shrink text-[15px] leading-5 text-muted-foreground">{t("people.one_message")}</Text>
              <TextButton label={t("people.see_it")} onPress={() => panel.set("message")} />
            </View>
            <If when={picked().length} else={<Cta label={t("people.choose")} onPress={choose} />}>
              <Cta label={everyone() ? t("people.send_all", { count: picked().length }) : t("people.send", { people: peopleText(picked().length) })} busy={busy()} onPress={() => void send()} />
            </If>
          </If>
          <Cta look="plain" label={t(people.slack() && !fresh().length ? "common.done" : invited() ? "update.not_now" : "people.skip")} onPress={props.onDone} />
        </>
      }
    >
      <View class="pt-3">
        <If when={joined().length}>
          <View class="mb-5 flex-row items-center gap-3 rounded-[20px] bg-pale/60 p-3.5 pr-4">
            <Mark size={40} />
            <View class="shrink flex-1">
              <Text class="text-base font-semibold leading-[22px] text-foreground">{t("people.came", { count: joined().length, all: invited() })}</Text>
              <Text class="text-sm leading-5 text-muted-foreground">{namesText(joined(), 3)}</Text>
            </View>
            <Icon name="check" size={20} class="tint-success" />
          </View>
        </If>
        <Text role="header" class={`text-pretty text-foreground ${dense() ? "text-[26px] font-semibold leading-8" : "text-[30px] font-bold leading-9"}`}>{t(invited() ? "people.invite_rest" : props.begins ? "people.start" : "people.first")}</Text>
        <Text class={`pt-1.5 text-pretty text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{t(props.begins && !invited() ? "people.start_about" : "people.about")}</Text>
        <Card class="mt-5 px-4">
          <Each of={WORK} key="index">
            {(work, index) => (
              <View class={`min-h-[61px] flex-row items-center gap-3 py-2 ${divided(index())}`}>
                <Logo bare service={work()[1]} size={28} />
                <View class="shrink flex-1">
                  <Text class="text-base font-semibold leading-[22px] text-foreground">{t(`people.${work()[0]}`)}</Text>
                  <Text class="text-sm leading-5 text-muted-foreground">{t(`people.${work()[0]}_team`)}</Text>
                </View>
              </View>
            )}
          </Each>
        </Card>
        <If when={people.slack()} else={<Waiting class="py-6" />}>
          <If when={fresh().length} else={<Blank text={t("people.nobody")} />}>
            <Card class="mt-3.5">
              <Button onPress={choose} class="min-h-[66px] flex-row items-center gap-3.5 px-4 py-2.5 active:bg-muted hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link">
                <View accessibilityElementsHidden class="flex-row">
                  <Each of={shown().slice(0, 3)} key={(person) => person.id}>
                    {(person, index) => <View class={`border-2 border-card ${dense() ? "rounded-full" : "rounded-[11px]"}`} style={{ marginLeft: index() ? -8 : 0 }}><Face name={person().name} image={person().image} size={32} /></View>}
                  </Each>
                </View>
                <View class="shrink flex-1">
                  <Text class="text-base font-semibold leading-[22px] text-foreground">{!picked().length ? t("people.in_slack", { people: peopleText(fresh().length) }) : everyone() ? t("people.everyone", { people: peopleText(picked().length) }) : peopleText(picked().length)}</Text>
                  <Text class="text-sm leading-5 text-muted-foreground">{namesText(shown())}</Text>
                </View>
                <Icon name="chevronRight" size={18} class="tint-muted-foreground" />
              </Button>
            </Card>
          </If>
        </If>
      </View>
      <PeoplePanel open={panel() === "people"} title={t("people.who")} people={fresh()} groups={people.slack()?.groups} chosen={picked().map(({ id }) => id)} onChange={chosen.set} onClose={close} />
      <MessagePanel open={panel() === "message"} text={people.slack()?.message ?? ""} onClose={close} />
    </Page>
  );
}

/** The dots stand for at most this many people. In a larger team one dot stands for several. */
const DOTS = 45;
/** The dot of someone who got an invitation. */
const INVITED = "bg-[#b3b9f0] dark:bg-[#4a56a6]";

/** One group of the team, with its first people behind a press. */
function Group(props: { color: string; title: string; people: Person[]; first?: boolean; action?: JSX.Element; onAll: () => void }) {
  const open = signal(false);
  const FIRST = 6;
  const shown = () => props.people.length > FIRST ? props.people.slice(0, FIRST - 1) : props.people;
  return (
    <View class={divided(props.first ? 0 : 1)}>
      {/* What opens stands at the end of the row, before the button if there is one, and ends where that ends. */}
      <View class={`flex-row items-center ${props.action ? "pr-4" : ""}`}>
        <Button expanded={open()} onPress={() => open.update((now) => !now)} class={`min-h-[60px] flex-1 flex-row items-center gap-3 py-2 pl-4 active:bg-muted hover:bg-muted/60 ${props.action ? "pr-3" : "pr-4"}`}>
          <View class={`h-3.5 w-3.5 rounded-[5px] ${props.color}`} />
          <View class="shrink flex-1">
            <Text class="text-base font-semibold leading-[22px] text-foreground">{props.title}<Text class="font-normal text-muted-foreground">{`\u00a0\u00a0${props.people.length}`}</Text></Text>
            <Text class="text-sm leading-5 text-muted-foreground">{namesText(props.people)}</Text>
          </View>
          <Icon name={open() ? "chevronDown" : "chevronRight"} size={18} class="tint-muted-foreground" />
        </Button>
        {props.action}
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

/** Who is on the team, and who is not yet: a table on a computer, and the team at a glance on a phone. */
export function TeamPage(props: { back?: Back | null; people: People; onInvite: () => void }) {
  return <If when={roomy()} else={<PhoneTeam {...props} />}><MembersPage back={props.back} people={props.people} /></If>;
}

function PhoneTeam(props: { back?: Back | null; people: People; onInvite: () => void }) {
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
  const failed = signal<string | null>(null);
  /** Those who have not come within a day can hear from Setall once more. */
  const late = () => invited().filter(({ remindable }) => remindable);
  const busy = signal(false);
  const reminded = signal(false);
  async function remind() {
    batch(() => { busy.set(true); failed.set(null); });
    const result = await people.write(late().map(({ id }) => id));
    batch(() => { busy.set(false); reminded.set(!result.failed); failed.set(result.failed ? t("people.failed", { people: peopleText(result.failed) }) : null); });
    Haptics.notification(result.failed ? "error" : "success");
  }
  /** A team without Slack hands out a link. */
  const token = signal<string | null>(null);
  const link = createCopy(() => serverUrl(`/join/${token() ?? ""}`));
  async function copyLink() {
    failed.set(null);
    const path = await teamPath("invite-link");
    const current = token() ?? (await get<InviteLink>(path).catch(() => null))?.token
      ?? await api(path, { method: "POST" }).then(async (response) => response.ok ? (await response.json() as InviteLink).token : null).catch(() => null);
    token.set(current);
    if (current) link.copy();
    else failed.set(t("common.load_failed"));
  }
  void people.load();
  const pull = createPull(people.load, () => people.failed() && Boolean(people.members()));
  return (
    <Page testID="team" narrow back={props.back} title={t("team.yours")} pull={pull}>
      <If when={people.members()} else={<If when={people.failed()} else={<Waiting class="py-6" />}><Blank text={t("common.load_failed")} onRetry={() => void people.load()} /></If>}>
        <Card class="mt-5">
          <View class="gap-3 px-4 pb-4 pt-3.5">
            <Text class="text-base font-semibold leading-[22px] text-foreground">{people.slack() ? t("people.joined", { count: people.here().length, all: total() }) : peopleText(people.here().length)}</Text>
            <View accessibilityElementsHidden class="flex-row flex-wrap gap-[7px]"><Each of={dots()} key="index">{(color) => <View class={`h-3.5 w-3.5 rounded-[5px] ${color()}`} />}</Each></View>
          </View>
          <View class="h-px bg-border" />
          <Group first color="bg-primary" title={t("people.here")} people={people.here()} onAll={() => all.set({ title: t("people.here"), people: people.here() })} />
          <If when={invited().length}>
            <Group
              color={INVITED} title={t("people.waiting")} people={invited()} onAll={() => all.set({ title: t("people.waiting"), people: invited() })}
              action={
                <If when={late().length} else={<If when={reminded()}><Text accessibilityLiveRegion="polite" class="text-[15px] text-muted-foreground">{t("people.reminded")}</Text></If>}>
                  <Chip label={t("people.remind")} disabled={busy()} onPress={() => void remind()} />
                </If>
              }
            />
          </If>
          <If when={fresh().length}>
            <Group color="bg-accent" title={t("people.new")} people={fresh()} action={<Chip label={t("people.invite_action")} onPress={props.onInvite} />} onAll={() => all.set({ title: t("people.new"), people: fresh() })} />
          </If>
        </Card>
        <If when={isAdmin()}>
          <View class="items-start gap-2 px-1 pt-5">
            <TextButton label={t(link.copied() ? "common.copied" : "people.copy_link")} onPress={() => void copyLink()} />
          </View>
        </If>
        <Trouble class="px-1 pt-3" text={failed()} />
      </If>
      <PeoplePanel open={all() !== null} title={all()?.title ?? ""} people={all()?.people ?? []} onClose={() => all.set(null)} />
    </Page>
  );
}
