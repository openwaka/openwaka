import { batch, cleanup, signal, Text, View, WebView, type JSX, type ViewRef, type WebViewRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { Doc as SharedDoc, DocList, DocRequest, DocRequestReply } from "../../../packages/protocol/src/api";
import { isChatDocLink } from "../../../packages/protocol/src/chat-media";
import { DOC_ACCESS_COPY, docAccessText, settlesDocRequest, type DocRequestAnswer } from "../../../packages/protocol/src/doc-access-copy";
import type { Locale } from "../../../packages/protocol/src/locale";
import type { DocAccessRequest } from "../../../packages/protocol/src/web-chat";
import { PartIcon } from "./page-parts";
import { dateText, named, Nothing, roomy, small, WaitingRows } from "./places-ui";
import { createPull } from "./pull";
import { api, get, language, loadUrl, openLink, serverUrl, teamPath, token, whileOpen } from "./session";
import { BackLink, Blank, Card, Chip, Cta, dense, divided, FOCUS_IN, Icon, Page, PageHeader, ROW, SearchField, TextButton, topSpace, Trouble, type Back } from "./ui";

/** `pinned` is the version a link names. */
export type Doc = DocList["items"][number] & { pinned?: string | null };

/** The doc behind a link in a conversation. Null leaves the link to the browser: a site, another page, or a doc this member cannot read. */
export async function linkedDoc(link: string): Promise<Doc | null> {
  if (!isChatDocLink(link, new URL(serverUrl("/")).origin)) return null;
  const { pathname, searchParams } = new URL(serverUrl(link));
  const pinned = searchParams.get("version");
  const doc = await get<SharedDoc>(`/api/docs/${pathname.split("/")[2]}${pinned ? `?version=${pinned}` : ""}`).catch(() => null);
  return doc?.kind === "doc" ? { ...doc, creatorName: null, pinned } : null;
}

const about = (doc: Doc) => [doc.creatorName, doc.version && dateText(doc.version.createdAt)].filter(Boolean).join(" · ");

/** The docs that one read brings. */
const AT_ONCE = 50;
/** How long the member has stopped typing before the search runs. */
const TYPED_MS = 250;

type Found = { query: string; docs: Doc[]; next: number | null };
/** What the list showed when the doc `opened` was opened there, for whoever comes back from it. */
let left: { opened: string; query: string; list: Found; at: number } | null = null;
let returns = false;
/** The next team, or the next member, has other docs. */
export function forgetDocs() {
  left = null;
  returns = false;
}

/** The team's docs that the member can open, the latest first. */
export function DocsPage(props: { back?: Back | null; onOpen: (doc: Doc) => void }) {
  const kept = returns ? left : null;
  forgetDocs();
  const query = signal(kept?.query ?? "");
  const list = signal<Found | null>(kept?.list ?? null);
  let at = kept?.at ?? 0;
  const failed = signal(false);
  /** Reads the docs after those that are shown. */
  const more = signal(false);
  let reading = 0;
  /** Gives whether the docs came. With `quiet` the page does not say that they did not. */
  async function read(offset = 0, quiet = false): Promise<boolean> {
    const mine = ++reading;
    const words = query().trim();
    batch(() => { failed.set(false); more.set(offset > 0); });
    const params = new URLSearchParams({ sort: "updated", limit: String(AT_ONCE), ...(words ? { query: words } : {}), ...(offset ? { offset: String(offset) } : {}) });
    const page = await teamPath(`docs?${params}`).then((path) => get<DocList>(path)).catch(() => null);
    // The member has typed on since.
    if (mine !== reading) return true;
    batch(() => { more.set(false); failed.set(!page && !quiet); });
    if (!page) return false;
    const before = offset ? list()?.docs ?? [] : [];
    list.set({ query: words, docs: [...before, ...page.items.filter(({ id }) => !before.some((doc) => doc.id === id))], next: page.nextOffset ?? null });
    return true;
  }
  // A read brings the first docs. Whoever had more of them keeps those.
  if (!kept || kept.list.docs.length <= AT_ONCE) void read();
  let missed = false;
  const pull = createPull(async () => { missed = !await read(0, Boolean(list())) && Boolean(list()); }, () => missed);
  let typed: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(typed));
  const search = (text: string) => {
    query.set(text);
    clearTimeout(typed);
    typed = setTimeout(() => void read(), TYPED_MS);
  };
  // A site shows live data only in the web reader, so it opens in the browser.
  function open(doc: Doc) {
    if (doc.kind === "site") return openLink(`/p/${doc.id}`);
    const now = list();
    left = now && { opened: doc.id, query: query(), list: now, at };
    props.onOpen(doc);
  }
  const field = (look: string) => <SearchField testID="doc-search" label={t("docs.search")} value={query()} onChange={search} class={look} />;
  return (
    <Page testID="docs" back={props.back} title={t("docs.title")} from={at} onScroll={(y) => { at = y; }} actions={roomy() ? field("w-60 shrink") : undefined} pull={pull}>
      <If when={!roomy()}>{field("mb-4 mt-5")}</If>
      <If when={list()} else={<If when={!failed()}><WaitingRows /></If>}>
        {(now) => (
          <If when={now().docs.length} else={<If when={!failed()}><Nothing text={t(now().query ? "docs.no_match" : "docs.empty")} about={now().query ? undefined : t("docs.empty_about")} /></If>}>
            <Card>
              <Each of={now().docs} key={(doc) => doc.id}>
                {(doc, index) => (
                  <Button testID="doc-row" accessibilityHint={doc().kind === "site" ? t("nav.on_web") : undefined} onPress={() => open(doc())} class={`${dense() ? ROW : "min-h-[62px]"} flex-row items-center gap-3.5 py-2.5 active:bg-muted hover:bg-row-hover ${FOCUS_IN} ${roomy() ? "px-5" : "px-4"} ${divided(index())}`}>
                    <View accessibilityElementsHidden class="h-9 w-9 items-center justify-center rounded-lg bg-muted"><Icon name={doc().kind === "site" ? "globe" : "fileText"} size={18} class="tint-muted-foreground" /></View>
                    <View class="min-w-0 shrink flex-1">
                      <Text class={`truncate text-foreground ${named()}`}>{doc().title}</Text>
                      <If when={roomy() ? doc().creatorName : about(doc())}>{(text) => <Text class={`truncate text-muted-foreground ${small()}`}>{text()}</Text>}</If>
                    </View>
                    <If when={roomy() ? doc().version : null}>{(version) => <Text class={`text-muted-foreground ${small()}`}>{dateText(version().createdAt)}</Text>}</If>
                    {/* It opens in the browser. */}
                    <If when={doc().kind === "site"}><PartIcon name="arrowUpRight" size={16} class="tint-muted-foreground" /></If>
                  </Button>
                )}
              </Each>
            </Card>
            <If when={now().next}>{(next) => <View class="items-center pt-5"><Chip label={t("places.show_more")} busy={more()} onPress={() => void read(next())} /></View>}</If>
          </If>
        )}
      </If>
      <If when={failed()}><View class="pt-3"><Nothing text={t("common.load_failed")} onRetry={() => void read(list()?.query === query().trim() ? list()?.next ?? 0 : 0)} /></View></If>
    </Page>
  );
}

/** What stands over a doc or a picture that has the page to itself: the way back, its name with one line about it, and what to do with it. On a computer, `news` takes the place of that line. */
export const ReaderHead = (props: { ref?: (back: ViewRef) => void; back: Back; title: string; note?: string; news?: JSX.Element; action?: string; busy?: boolean; onAction: () => void }) => (
  <If
    when={dense()}
    else={
      <View class="border-b border-border px-4 pb-4" style={{ paddingTop: topSpace() }}>
        <View class="flex-row items-center justify-between gap-3 pr-1">
          <BackLink ref={props.ref} back={props.back} />
          <If when={props.action}>{(action) => <TextButton label={action()} busy={props.busy} onPress={props.onAction} />}</If>
        </View>
        <Text role="header" class="px-1 pt-1 text-pretty text-[22px] font-bold leading-7 text-foreground">{props.title}</Text>
        <If when={props.note}><Text class={`px-1 pt-1 text-muted-foreground ${small()}`}>{props.note}</Text></If>
      </View>
    }
  >
    {/* As the head of every other page has it. */}
    <View class="border-b border-border pb-4" style={{ paddingTop: topSpace() }}>
      <View class="w-full max-w-[1016px] self-center px-5">
        <BackLink ref={props.ref} back={props.back} />
        <View class="pt-2"><PageHeader title={props.title} note={props.note} news={props.news}><If when={props.action}>{(action) => <Chip label={action()} busy={props.busy} onPress={props.onAction} />}</If></PageHeader></View>
      </View>
    </View>
  </If>
);

/** One doc, on white paper of its own. */
export function DocPage(props: { doc: Doc; back: Back; onAsk: () => void }) {
  const failed = signal(false);
  let page: WebViewRef | undefined;
  const load = () => {
    failed.set(false);
    page?.load({ src: loadUrl(`/api/docs/${props.doc.id}/file?inline=1${props.doc.pinned ? `&version=${props.doc.pinned}` : ""}`), headers: { Authorization: `Bearer ${token()}` } });
  };
  return (
    <View testID="doc" class={`flex-1 ${dense() ? "bg-background" : "bg-card"}`}>
      <ReaderHead
        title={props.doc.title} note={about(props.doc) || undefined} action={t("docs.ask")} onAction={props.onAsk}
        back={dense() ? { ...props.back, onPress: () => { returns = left?.opened === props.doc.id; props.back.onPress(); } } : props.back}
      />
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
    </View>
  );
}

const DECISION = "/eve/v1/doc-access/decision";
const DECISION_REFRESH_MS = 30_000;

/** A teammate's request to open a doc, for whoever may share it. The same card in Slack or Teams may be answered first. */
export function AccessRequest(props: { request: DocAccessRequest }) {
  const { docId, memberId } = props.request;
  const locale = t("common.language") as Locale;
  const copy = DOC_ACCESS_COPY[locale];
  /** Null once the doc is gone or this person may no longer share it, and undefined until that is read. */
  const asked = signal<DocRequest | null | undefined>(undefined);
  const failed = signal(false);
  const answering = signal(false);
  const answer = signal<DocRequestAnswer | null>(null);

  async function load() {
    const response = await api(`${DECISION}?${new URLSearchParams({ doc: docId, member: memberId })}`).catch(() => null);
    failed.set(!response?.ok && response?.status !== 404);
    if (!failed()) asked.set(response!.ok ? await response!.json() as DocRequest : null);
  }

  async function decide(decision: "allow" | "decline") {
    Haptics.impact("medium");
    answering.set(true);
    answer.set(null);
    const response = await api(DECISION, { method: "POST", body: { docId, memberId, decision } }).catch(() => null);
    answer.set(response?.ok ? (await response.json() as DocRequestReply).state : "failed");
    await load();
    answering.set(false);
  }

  /** How the request ended. While an answer is being saved, the server has it as ended. */
  const outcome = () => {
    const now = asked();
    const last = answer();
    if (now === null) return last === "forbidden" ? last : "ended";
    if (now && now.state !== "open" && !answering()) return now.state;
    return last && settlesDocRequest(last) ? last : null;
  };
  whileOpen(DECISION_REFRESH_MS, () => { if (!outcome() && !answering()) void load(); });

  // Sharing, which the texts speak of, is on the doc's page on the web.
  const open = () => openLink(`/p/${docId}`);
  return (
    <View testID="doc-request" class="w-full gap-3">
      <If when={failed() && !asked()}>
        <Trouble text={t("common.load_failed")} />
        <View class="flex-row"><Chip label={t("common.retry")} onPress={() => void load()} /></View>
      </If>
      <If
        when={outcome()}
        else={
          <If when={asked()}>
            {(now) => (
              <>
                <If when={now().email !== now().name && now().email}>{(email) => <Text class={`text-muted-foreground ${dense() ? "text-[13px]" : "text-[15px] leading-[21px]"}`}>{email()}</Text>}</If>
                <Trouble text={answer() && docAccessText(answer()!, now(), locale)} />
                <View class="flex-row flex-wrap items-center gap-2.5">
                  <Cta small label={copy.allow} disabled={answering()} onPress={() => void decide("allow")} />
                  <Cta small look="quiet" label={copy.decline} disabled={answering()} onPress={() => void decide("decline")} />
                  <TextButton label={copy.open} onPress={open} />
                </View>
              </>
            )}
          </If>
        }
      >
        {(ended) => (
          <Card class="items-start gap-2 px-4 py-3">
            <Text testID="decision" class={`text-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{docAccessText(ended(), asked() ?? undefined, locale)}</Text>
            <If when={asked()}><TextButton label={copy.open} onPress={open} /></If>
          </Card>
        )}
      </If>
    </View>
  );
}
