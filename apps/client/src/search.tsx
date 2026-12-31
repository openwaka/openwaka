import { batch, cleanup, computed, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Command, CommandDialog, Input, InputGroup, InputGroupAddon, InputGroupButton, type CommandItem, type InputRef } from "nsh-ui";

import type { JobMatch, JobSearch } from "../../../packages/protocol/src/api";
import { agoText, type Jobs, type OpenJob } from "./jobs";
import { api, teamPath } from "./session";
import { has, News, placeName, PLACES, says, type Place } from "./sidebar";
import { dense, Icon, onOpening, TextButton } from "./ui";

/** How long the member has stopped typing before the server is asked, which reads all of their messages. */
const TYPED_MS = 300;
/** The server refuses a longer text. */
const LONGEST = 200;

const contains = (text: string | null, words: string) => Boolean(text?.toLowerCase().includes(words.toLowerCase()));

/** What the server found, or null when it could not say. */
async function ask(q: string): Promise<JobSearch | null> {
  const response = await api(await teamPath("jobs/search"), { method: "POST", body: { q } });
  // An older server has no such route, so only names are found. The words must not go into an address instead, which hosts log.
  if (response.status === 405) return { items: [] };
  return response.ok ? await response.json() as JobSearch : null;
}

/** Finds the member's conversations by what was said in them. Those whose name fits are there at once, and the server adds the others. */
export function createFinder(jobs: Jobs) {
  const text = signal("");
  const words = () => text().trim().slice(0, LONGEST);
  const found = signal<{ words: string; items: JobMatch[] } | null>(null);
  const failed = signal(false);
  let typed: ReturnType<typeof setTimeout> | undefined;
  let turn = 0;
  cleanup(() => { clearTimeout(typed); turn++; });

  async function read() {
    const mine = ++turn, asked = words();
    failed.set(false);
    const answer = await ask(asked).catch(() => null);
    // The member has typed on since.
    if (mine !== turn) return;
    if (answer) found.set({ words: asked, items: answer.items });
    else failed.set(true);
  }
  function write(next: string) {
    const before = words();
    text.set(next);
    if (words() === before) return;
    clearTimeout(typed);
    turn++;
    batch(() => { failed.set(false); if (!words()) found.set(null); });
    if (words()) typed = setTimeout(() => void read(), TYPED_MS);
  }

  /** While the member types on, what still fits stays. */
  const items = computed<JobMatch[]>(() => {
    if (!words()) return [];
    const { words: asked, items: matches } = found() ?? { words: "", items: [] };
    const there = (id: string) => !jobs.deleted().includes(id) || Boolean(jobs.find(id)?.conversation);
    const fits = matches.filter(({ id, title, excerpt }) => there(id) && (asked === words() || contains(title, words()) || contains(excerpt, words())));
    const named = [...jobs.all(), ...jobs.archived()].filter(({ title, from }) => contains(title, words()) || contains(from?.name ?? null, words()));
    return [
      ...named.map(({ id, title, at }) => ({ id, title, at, excerpt: fits.find((match) => match.id === id)?.excerpt ?? null })),
      ...fits.filter(({ id }) => !named.some((job) => job.id === id)).map((match) => ({ ...match, title: jobs.find(match.id)?.title ?? match.title })),
    ];
  });

  return { text, words, items, failed, write, retry: () => void read(), busy: () => Boolean(words()) && !failed() && found()?.words !== words() };
}
export type Finder = ReturnType<typeof createFinder>;

/** Where a phone searches. `leave` gets a function that puts the keyboard away, which would stay with this field under the page of what was found. */
export function FindField(props: { finder: Finder; leave: (blur: () => void) => void }) {
  let input: InputRef | undefined;
  props.leave(() => input?.blur());
  return (
    <InputGroup class={dense() ? "" : "h-11 rounded-[14px]"}>
      <InputGroupAddon><Icon name="search" size={dense() ? 16 : 20} class="tint-muted-foreground" /></InputGroupAddon>
      <Input
        ref={(ref) => { input = ref; }}
        testID="job-search" accessibilityLabel={t("home.search")} placeholder={t("home.search")} autoCapitalize="none" autoCorrect={false}
        value={props.finder.text()} onChange={({ value }) => props.finder.write(value)}
      />
      <If when={props.finder.text()}>
        <InputGroupAddon align="inlineEnd"><InputGroupButton iconOnly icon="x" accessibilityLabel={t("common.clear")} onPress={() => props.finder.write("")} /></InputGroupAddon>
      </If>
    </InputGroup>
  );
}

/** The words around a match, which stands out in them. */
export function Excerpt(props: { text: string; words: string; class: string }) {
  const at = () => props.text.toLowerCase().indexOf(props.words.toLowerCase());
  const end = () => at() + props.words.length;
  return (
    <Text class={`truncate text-muted-foreground ${props.class}`}>
      <If when={at() >= 0} else={props.text}>{props.text.slice(0, at())}<Text class="font-medium text-foreground">{props.text.slice(at(), end())}</Text>{props.text.slice(end())}</If>
    </Text>
  );
}

/** Says that the messages could not be searched. What fits by its name still shows. */
export const SearchFailed = (props: { finder: Finder; class?: string }) => (
  <View class={`flex-row items-center gap-3 ${props.class ?? "justify-between"}`}>
    <Text class="shrink text-[13px] leading-5 text-muted-foreground">{t("nav.search_failed")}</Text>
    <TextButton label={t("common.retry")} onPress={props.finder.retry} />
  </View>
);

/** Finds a conversation by its name or by what was said in it, and a page by its name, with the keyboard alone. */
export function SearchPanel(props: { open: boolean; jobs: Jobs; onJob: (job: OpenJob) => void; onOpen: (place: Place) => void; onNew: () => void; onUpdates: () => void; onSettings: () => void; onClose: () => void }) {
  const { jobs } = props;
  const finder = createFinder(jobs);
  onOpening(() => props.open, () => finder.write(""));
  const pages = (): CommandItem[] => [
    { id: "new", label: t("chat.new"), shortcut: "mod+n" },
    ...PLACES.filter(({ name }) => has(name)).map(({ name }) => ({ id: `page:${name}`, label: placeName(name) })),
    { id: "updates", label: t("update.kind") },
    { id: "settings", label: t("nav.settings"), shortcut: "mod+," },
  ].filter(({ label }) => finder.words().split(/\s+/).every((word) => contains(label, word))).map((item) => ({ ...item, group: t("nav.pages") }));
  /** The main chat has no name of its own. */
  const nameOf = ({ id, title }: { id: string; title: string }) => id === "chat" ? placeName("chat") : title;
  const items = (): CommandItem[] => {
    const { pinned, mine, team } = jobs.groups();
    const listed = finder.words()
      ? finder.items().map((match) => ({ id: match.id, label: nameOf(match), group: t("nav.chats") }))
      : ([["nav.pinned", pinned], ["nav.recent", mine], ["nav.shared", team]] as const).flatMap(([group, of]) => of.map(({ id, title }) => ({ id, label: title, group: t(group) })));
    return [...listed, ...pages()];
  };
  function choose(id: string) {
    const match = finder.items().find((one) => one.id === id);
    props.onClose();
    const job = jobs.find(id) ?? (match && id !== "chat" ? { id, title: match.title, service: null } : null);
    if (job) props.onJob(job);
    else if (id === "new") props.onNew();
    else if (id === "updates") props.onUpdates();
    else if (id === "settings") props.onSettings();
    else props.onOpen(id.replace("page:", "") as Place);
  }
  return (
    <CommandDialog open={props.open} onOpenChange={({ open }) => { if (!open) props.onClose(); }} accessibilityLabel={t("nav.search")} class="max-w-[560px]">
      <Command
        testID="search"
        items={items()}
        filterable={false}
        loading={finder.busy()}
        onQueryChange={({ query }) => finder.write(query)}
        accessibilityLabel={t("nav.search")}
        placeholder={t("nav.search")}
        onSelect={({ id }) => choose(id)}
        separator={false}
        renderItem={(entry) => {
          // The row stands already when the server adds what it found.
          const job = () => jobs.find(entry.id);
          const match = () => finder.items().find(({ id }) => id === entry.id);
          return (
            <View class="shrink flex-1 flex-row items-center gap-3">
              <View class="shrink flex-1">
                <Text class="truncate text-sm">{entry.label}</Text>
                <If when={match()?.excerpt}>{(text) => <Excerpt text={text()} words={finder.words()} class="text-[13px] leading-[18px]" />}</If>
              </View>
              <If when={job()?.archivedAt}><Text class="text-xs text-muted-foreground">{t("nav.archived")}</Text></If>
              <If when={match()?.excerpt && match()?.at}>{(at) => <Text class="text-xs text-muted-foreground">{agoText(at())}</Text>}</If>
              <If when={job() && says(job()!)}><News state={job()!.state} /></If>
            </View>
          );
        }}
        empty={<If when={finder.failed()} else={<Text class="px-4 py-8 text-center text-[13px] leading-5 text-muted-foreground">{t("nav.search_none")}</Text>}><SearchFailed finder={finder} class="justify-center px-4 py-8" /></If>}
        footer={<View><If when={finder.failed() && items().length}><SearchFailed finder={finder} class="justify-between border-t border-border px-4 py-2.5" /></If></View>}
      />
    </CommandDialog>
  );
}
