import { Text, View } from "nsh";
import { Command, Dialog } from "nsh/base";
import { t } from "nsh/i18n";

import { stateText, type Jobs, type OpenJob } from "./jobs";
import { has, placeName, PLACES, type Place } from "./sidebar";
import { Icon } from "./ui";

/** Finds a conversation or a page by its name, with the keyboard alone. It looks through what the app already has, not on the server. */
export function SearchPanel(props: { open: boolean; jobs: Jobs; onJob: (job: OpenJob) => void; onOpen: (place: Place) => void; onNew: () => void; onSettings: () => void; onClose: () => void }) {
  const { jobs } = props;
  const items = () => [
    ...jobs.all().map((job) => ({ id: job.id, label: job.title, group: t(job.from ? "nav.shared" : "nav.recent"), keywords: job.from ? [job.from.name] : [] })),
    { id: "new", label: t("chat.new"), group: t("nav.pages") },
    ...PLACES.filter(({ name }) => has(name)).map(({ name }) => ({ id: `page:${name}`, label: placeName(name), group: t("nav.pages") })),
    { id: "settings", label: t("nav.settings"), group: t("nav.pages") },
  ];
  function choose(id: string) {
    props.onClose();
    const job = jobs.find(id);
    if (job) props.onJob(job);
    else if (id === "new") props.onNew();
    else if (id === "settings") props.onSettings();
    else props.onOpen(id.replace("page:", "") as Place);
  }
  return (
    <Dialog open={props.open} onOpenChange={({ open }) => { if (!open) props.onClose(); }} animation="fade" accessibilityLabel={t("nav.search")} class="mx-auto mb-auto mt-[12%] w-[560px] max-w-[92%]" backdropClass="bg-overlay">
      <Command
        testID="search"
        autoFocus
        items={items()}
        accessibilityLabel={t("nav.search")}
        placeholder={t("nav.search")}
        onSelect={({ id }) => choose(id)}
        onCancel={props.onClose}
        class="w-full overflow-hidden rounded-2xl border border-border bg-popover"
        searchBarClass="h-[52px] flex-row items-center gap-3 border-b border-border px-4"
        searchPrefix={<Icon name="search" size={18} class="tint-muted-foreground" />}
        searchClass="h-full flex-1 text-[15px] text-foreground caret-link placeholder:text-muted-foreground"
        listClass="max-h-[360px] p-1.5"
        separator={false}
        groupClass="px-2.5 pb-1 pt-3 text-xs font-medium text-muted-foreground"
        itemClass="h-9 flex-row items-center gap-3 rounded-md px-2.5 focus:bg-muted active:bg-accent"
        renderItem={(entry) => {
          const job = jobs.find(entry.id);
          return (
            <>
              <Text class="shrink flex-1 truncate text-sm text-foreground">{entry.label}</Text>
              <If when={job && stateText(job).calls}><View class="h-1.5 w-1.5 rounded-full bg-link" /></If>
            </>
          );
        }}
        empty={<Text class="px-4 py-8 text-center text-sm text-muted-foreground">{t("nav.search_none")}</Text>}
      />
    </Dialog>
  );
}
