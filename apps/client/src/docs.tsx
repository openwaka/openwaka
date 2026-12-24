import { signal, Text, View, WebView, type WebViewRef } from "nsh";
import { t } from "nsh/i18n";

import type { Doc as SharedDoc, DocList } from "../../../packages/protocol/src/api";
import { isChatDocLink } from "../../../packages/protocol/src/chat-media";
import { get, language, loadUrl, openLink, serverUrl, teamPath, token } from "./session";
import { BackLink, Blank, Card, divided, Page, Row, TextButton, topSpace, Waiting, type Back } from "./ui";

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

const dayText = (iso: string) => new Date(iso).toLocaleDateString(language(), { month: "short", day: "numeric" });
const about = (doc: Doc) => [doc.creatorName, doc.version && dayText(doc.version.createdAt)].filter(Boolean).join(" · ");

/** The team's docs that the member can open, the latest first. */
export function DocsPage(props: { back: Back | null; onOpen: (doc: Doc) => void }) {
  const docs = signal<Doc[] | null>(null);
  const failed = signal(false);
  async function load() {
    failed.set(false);
    const list = await teamPath("docs?sort=updated&limit=50").then((path) => get<DocList>(path)).catch(() => null);
    if (list) docs.set(list.items);
    else failed.set(true);
  }
  void load();
  // A site shows live data only in the web reader, so it opens in the browser.
  const open = (doc: Doc) => doc.kind === "site" ? openLink(`/p/${doc.id}`) : props.onOpen(doc);
  return (
    <Page back={props.back} title={t("docs.title")}>
      <If when={failed()}><Blank text={t("common.load_failed")} onRetry={() => void load()} /></If>
      <If when={docs()} else={<If when={!failed()}><Waiting class="py-6" /></If>}>
        {(list) => (
          <If when={list().length} else={<Blank text={t("docs.empty")} />}>
            <Card class="mt-5">
              <Each of={list()} key={(doc) => doc.id}>{(doc, index) => <Row class={divided(index())} title={doc().title} detail={about(doc())} onPress={() => open(doc())} />}</Each>
            </Card>
          </If>
        )}
      </If>
    </Page>
  );
}

/** One doc, on white paper of its own. */
export function DocPage(props: { doc: Doc; back: Back; onAsk: () => void }) {
  const failed = signal(false);
  let page: WebViewRef | undefined;
  const load = () => {
    failed.set(false);
    page?.load({ src: loadUrl(`/api/docs/${props.doc.id}/file?inline=1${props.doc.pinned ? `&version=${props.doc.pinned}` : ""}`), headers: { Authorization: `Bearer ${token()}` } });
  };
  return (
    <View testID="doc" class="flex-1 bg-card">
      <View class="border-b border-border px-4 pb-4" style={{ paddingTop: topSpace() }}>
        <View class="flex-row items-center justify-between gap-3 pr-1">
          <BackLink back={props.back} />
          <TextButton label={t("docs.ask")} onPress={props.onAsk} />
        </View>
        <Text role="header" class="px-1 pt-1 text-pretty text-[22px] font-bold leading-7 text-foreground">{props.doc.title}</Text>
        <If when={about(props.doc)}>{(text) => <Text class="px-1 pt-1 text-sm leading-5 text-muted-foreground">{text()}</Text>}</If>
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
    </View>
  );
}
