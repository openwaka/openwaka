import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Command, CommandDialog, type CommandItem } from "nsh-ui";

import { stateText, type Jobs, type OpenJob } from "./jobs";
import { has, Leaves, onWeb, placeName, PLACES, visit, type AppPlace, type Place } from "./sidebar";

const placeOf = (id: string) => id.replace("page:", "") as Place;

/** Finds a conversation or a page by its name, with the keyboard alone. It looks through what the app already has, not on the server. */
export function SearchPanel(props: { open: boolean; jobs: Jobs; onJob: (job: OpenJob) => void; onOpen: (place: AppPlace) => void; onNew: () => void; onUpdates: () => void; onSettings: () => void; onClose: () => void }) {
  const { jobs } = props;
  const items = (): CommandItem[] => [
    ...jobs.all().map((job) => ({ id: job.id, label: job.title, group: t(job.from ? "nav.shared" : "nav.recent"), keywords: job.from ? [job.from.name] : [] })),
    { id: "new", label: t("chat.new"), group: t("nav.pages"), shortcut: "mod+n" },
    ...PLACES.filter(({ name }) => has(name)).map(({ name }) => ({ id: `page:${name}`, label: placeName(name), group: t("nav.pages") })),
    { id: "updates", label: t("update.kind"), group: t("nav.pages") },
    { id: "settings", label: t("nav.settings"), group: t("nav.pages"), shortcut: "mod+," },
  ];
  function choose(id: string) {
    props.onClose();
    const job = jobs.find(id);
    if (job) props.onJob(job);
    else if (id === "new") props.onNew();
    else if (id === "updates") props.onUpdates();
    else if (id === "settings") props.onSettings();
    else visit(placeOf(id), props.onOpen);
  }
  return (
    <CommandDialog open={props.open} onOpenChange={({ open }) => { if (!open) props.onClose(); }} accessibilityLabel={t("nav.search")} class="max-w-[560px]">
      <Command
        testID="search"
        items={items()}
        accessibilityLabel={t("nav.search")}
        placeholder={t("nav.search")}
        onSelect={({ id }) => choose(id)}
        separator={false}
        renderItem={(entry) => {
          const job = jobs.find(entry.id);
          return (
            <View class="shrink flex-1 flex-row items-center gap-3">
              <Text class="shrink flex-1 truncate text-sm">{entry.label}</Text>
              <If when={job && stateText(job).calls}><View class="h-1.5 w-1.5 rounded-full bg-link" /></If>
              <If when={onWeb(placeOf(entry.id))}><Leaves /></If>
            </View>
          );
        }}
        empty={<Text class="px-4 py-8 text-center text-sm text-muted-foreground">{t("nav.search_none")}</Text>}
      />
    </CommandDialog>
  );
}
