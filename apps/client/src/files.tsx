import { cleanup, Image, Scroll, signal, Text, View, type Signal } from "nsh";
import { Button, TextView, type TextViewDocument, type TextViewInline } from "nsh/base";
import { t } from "nsh/i18n";
import { Skeleton } from "nsh-ui";

import { chatFileLink, chatMediaType, isChatDocLink } from "../../../packages/protocol/src/chat-media";
import { api, serverUrl } from "./session";
import { dense, Icon, Panel, panelHeight, Row } from "./ui";

/** Something a message brings: a picture, a Setall doc, or another file. */
export type Attachment = { kind: "picture" | "doc" | "file"; name: string; url: string };
type Picture = { src: string; width: number; height: number };

/** The largest a picture gets in the conversation, in points. */
const PICTURE = { width: 280, height: 320 };

export const isPicture = (name: string) => chatMediaType(name)?.kind === "image";
export const asFile = (url: string, name: string): Attachment => ({ kind: isPicture(name) ? "picture" : "file", name, url });

/**
 * The docs and files a reply links, each once, in the order they appear, and the reply without the paragraphs that only name
 * one. The server ends a reply with such a paragraph for every file Setall sends. A link inside code is not one.
 */
export function readReply(markdown: string): { files: Attachment[]; document: TextViewDocument | null } {
  if (!/\/(?:p|files)\//.test(markdown)) return { files: [], document: null };
  const found = new Map<string, Attachment>();
  const { origin } = new URL(serverUrl("/"));
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const link = node as Partial<Extract<TextViewInline, { type: "link" }>>;
    if (link.type !== "link" || !link.url) return Object.values(node).forEach(visit);
    const file = chatFileLink(link.url, origin);
    const label = TextView.plainText({ blocks: [{ type: "paragraph", content: link.content ?? [] }] }).trim();
    const item = file ? asFile(link.url, file.filename) : isChatDocLink(link.url, origin) ? { kind: "doc" as const, name: label || link.url, url: link.url } : null;
    if (item && !found.has(serverUrl(link.url))) found.set(serverUrl(link.url), item);
  };
  const document = TextView.parse(markdown);
  visit(document);
  const names = (part: TextViewInline) => part.type === "link" ? found.has(serverUrl(part.url)) : part.type === "break" || part.type === "text" && !part.text.trim();
  const blocks = document.blocks.filter((block) => block.type !== "paragraph" || !block.content.every(names));
  return { files: [...found.values()], document: { ...document, blocks } };
}

/**
 * Pictures from the Setall server. Their addresses ask for this app's session, which `Image` cannot send, so the app reads them
 * itself. They stay for as long as the conversation or the page does, because rows are reused while it scrolls.
 */
export function createPictures() {
  const pictures = new Map<string, Signal<Picture | null | undefined>>();
  let closed = false;

  async function read(url: string) {
    // Only the Setall server may see the session.
    const { pathname, search } = new URL(serverUrl(url));
    const response = await api(pathname + search);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.blob();
  }

  async function show(bytes: Blob): Promise<Picture | null> {
    const src = URL.createObjectURL(bytes);
    const size = closed ? null : await Image.getSize(src).catch(() => null);
    if (size && !closed) return { src, ...size };
    URL.revokeObjectURL(src);
    return null;
  }

  function add(url: string, bytes: Promise<Blob>) {
    const added = signal<Picture | null | undefined>(undefined);
    pictures.set(url, added);
    void bytes.then(show).catch(() => null).then((next) => added.set(next));
    return added;
  }
  cleanup(() => {
    closed = true;
    for (const picture of pictures.values()) if (picture()) URL.revokeObjectURL(picture()!.src);
  });

  return {
    /** undefined while it loads, null when it cannot be shown. */
    at: (url: string) => (pictures.get(url) ?? add(url, read(url)))(),
    /** The person's own picture is on this device, so it need not come back from the server. */
    keep: (url: string, bytes: Blob) => { if (!pictures.has(url)) add(url, Promise.resolve(bytes)); },
  };
}

export const kindText = ({ kind, name }: Attachment) => kind === "doc" ? t("docs.title") : /\.(\w{1,8})$/.exec(name)?.[1]?.toUpperCase();

/** A doc or a file: its name, and what kind it is. In a message it takes no more room than it needs. */
const FileRow = (props: { item: Attachment; said?: boolean; onPress: () => void }) => (
  <Row
    class={`w-full overflow-hidden border border-border bg-card ${dense() ? `rounded-xl ${props.said ? "max-w-[420px]" : ""}` : "max-w-[400px] rounded-[20px]"}`}
    lead={<Icon name="fileText" class="tint-link" />}
    title={props.item.name || t("chat.file")}
    detail={kindText(props.item)}
    onPress={props.onPress}
  />
);

/** Everything a conversation made or was given, the latest first. */
export function FilesPanel(props: { open: boolean; files: Attachment[]; onOpen: (url: string) => void; onClose: () => void }) {
  return (
    <Panel open={props.open} title={t("job.files")} onClose={props.onClose}>
      <Scroll style={{ maxHeight: panelHeight() }} contentClass={`gap-2.5 pt-4 ${dense() ? "px-5" : "px-4"}`}>
        <Each of={props.files} key={(file) => file.url}>{(file) => <FileRow item={file()} onPress={() => props.onOpen(file().url)} />}</Each>
      </Scroll>
    </Panel>
  );
}

/** The corners of a picture. */
const corners = () => dense() ? "rounded-xl" : "rounded-[20px]";

/** What a message brings, each on its own line. */
export function Attachments(props: { of: Attachment[]; pictures: ReturnType<typeof createPictures>; onOpen: (url: string) => void }) {
  return (
    <Each of={props.of} key={(item) => item.url}>
      {(item) => {
        const open = () => props.onOpen(item().url);
        const picture = () => item().kind === "picture" ? props.pictures.at(item().url) : null;
        return (
          <If when={picture() !== null} else={<FileRow said item={item()} onPress={open} />}>
            <If when={picture()} else={<Skeleton class={`h-44 w-64 ${corners()}`} />}>
              {(shown) => {
                const width = () => Math.min(PICTURE.width, shown().width, PICTURE.height * shown().width / shown().height);
                return (
                  <Button accessibilityLabel={item().name} onPress={open} class={`self-start overflow-hidden border border-border bg-muted active:opacity-80 focus-visible:ring-2 focus-visible:ring-link ${corners()}`}>
                    <Image src={shown().src} style={{ width: width(), height: width() * shown().height / shown().width }} />
                  </Button>
                );
              }}
            </If>
          </If>
        );
      }}
    </Each>
  );
}
