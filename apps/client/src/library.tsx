import { platform, safeAreaInsets, Scroll, signal, Text, View, WebView, type JSX, type WebViewRef } from "nsh";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";

import type { Task } from "../../../packages/protocol/src/api";
import { loadUrl, openLink, token } from "./session";
import { Blank, Row, Title, Toggle, wide } from "./ui";
import { dayText, scheduleText, weekdayInitials, type Doc, type Workspace } from "./workspace";

/** A list from the server: its rows, or why there are none. */
function Loaded(props: { ready: boolean; empty: string | null; work: Workspace; retry: () => void; children: JSX.Element }) {
  return (
    <Scroll class="flex-1" contentClass="px-6 pb-6 pt-1">
      <If when={props.work.failed()}>
        <Blank text={t("common.load_failed")} onRetry={props.retry} />
      </If>
      <If when={props.work.saveFailed()}><Text role="alert" class="py-2 text-sm text-destructive">{t("common.save_failed")}</Text></If>
      <If when={props.ready} else={<If when={!props.work.failed()}><View class="gap-5 pt-4"><View class="h-4 w-40 rounded-full bg-muted" /><View class="h-4 w-56 rounded-full bg-muted" /><View class="h-4 w-32 rounded-full bg-muted" /></View></If>}>
        <If when={props.empty}>{(text) => <Blank text={text()} />}</If>
        {props.children}
      </If>
    </Scroll>
  );
}

function Days(props: { task: Task }) {
  const on = (day: number) => props.task.schedule?.weekdays?.includes(day);
  return (
    <View accessibilityElementsHidden class="mt-2 flex-row gap-1">
      <Each of={weekdayInitials()} key="index">
        {(initial, index) => {
          const live = () => on(index() + 1) && props.task.status === "active";
          return (
            <View class={`h-6 w-6 items-center justify-center rounded-full ${live() ? "bg-accent" : on(index() + 1) ? "bg-muted" : ""}`}>
              <Text class={`text-xs ${live() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{initial()}</Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** Anyone may pause a task that runs for the team. Only its creator or an admin may turn it on again. */
const canSwitch = (task: Task) => task.canManage || task.status === "active" && task.visibility === "org";

export function Schedule(props: { work: Workspace }) {
  const { work } = props;
  return (
    <Loaded ready={work.tasks() !== null} empty={work.tasks()?.length === 0 ? t("schedule.empty") : null} work={work} retry={() => void work.loadTasks()}>
      <Each of={work.tasks()} key={(task) => task.id}>
        {(task, index) => (
          <View testID="task" class={`flex-row items-center gap-3 py-3.5 ${index() ? "border-t border-border" : ""}`}>
            <View class="shrink flex-1">
              <Text class={`text-base font-semibold leading-[22px] ${task().status === "active" ? "text-foreground" : "text-muted-foreground"}`}>{task().title}</Text>
              <Text class="text-sm leading-5 text-muted-foreground">{scheduleText(task().schedule)}</Text>
              <If when={task().schedule?.kind === "weekly"}><Days task={task()} /></If>
            </View>
            <Toggle on={task().status === "active"} label={task().title} disabled={!canSwitch(task())} onChange={(on) => void work.setActive(task(), on)} />
          </View>
        )}
      </Each>
    </Loaded>
  );
}

const about = (doc: Doc) => [doc.creatorName, doc.version && dayText(doc.version.createdAt)].filter(Boolean).join(" · ");

export function Docs(props: { work: Workspace; onOpen: (doc: Doc) => void }) {
  const { work } = props;
  // A site shows live data only in the web reader, so it opens in the browser.
  const open = (doc: Doc) => doc.kind === "site" ? openLink(`/p/${doc.id}`) : props.onOpen(doc);
  return (
    <Loaded ready={work.docs() !== null} empty={work.docs()?.length === 0 ? t("docs.empty") : null} work={work} retry={() => void work.loadDocs()}>
      <Each of={work.docs()} key={(doc) => doc.id}>
        {(doc, index) => (
          <View>
            <If when={index()}><View class="h-px bg-border" /></If>
            <Row class="-mx-4 rounded-2xl" title={doc().title} detail={about(doc())} onPress={() => open(doc())} />
          </View>
        )}
      </Each>
    </Loaded>
  );
}

/** One doc, under its name like any other list. */
export function DocPage(props: { doc: Doc; onBack: () => void; children?: JSX.Element }) {
  const insets = safeAreaInsets();
  const failed = signal(false);
  let page: WebViewRef | undefined;
  const load = () => {
    failed.set(false);
    page?.load({ src: loadUrl(`/api/docs/${props.doc.id}/file?inline=1${props.doc.pinned ? `&version=${props.doc.pinned}` : ""}`), headers: { Authorization: `Bearer ${token()}` } });
  };
  return (
    <View testID="doc" class="flex-1 bg-card">
      <View class="border-b border-border pb-4 pr-6" style={{ paddingTop: wide() ? 20 : Math.max(insets().top, platform.desktop ? titleBar().height : 0) + 4 }}>
        <Title text={props.doc.title} onBack={props.onBack} />
        <Text class="pl-[52px] text-sm leading-5 text-muted-foreground">{about(props.doc)}</Text>
      </View>
      <If when={failed()}>
        <View class="flex-1"><Blank text={t("common.load_failed")} onRetry={load} /></View>
      </If>
      <WebView
        ref={(ref) => { page = ref; load(); }}
        // Docs are written for white paper, and the page itself is transparent. Android would show its own error page.
        class={failed() ? "hidden" : "flex-1 bg-white"}
        allowNavigation={[new URL(loadUrl("/")).hostname]}
        onError={(event) => {
          const { code, url } = event as { code?: string; url?: string };
          // A link that leaves the doc belongs in the browser.
          if (code === "ERR_ACCESS_DENIED" && url) return openLink(url);
          failed.set(true);
        }}
      />
      {props.children}
    </View>
  );
}
