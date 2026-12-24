import { cleanup, Image, Scroll, signal, Text, View, type Signal } from "nsh";
import { Button, TextView, type TextViewDocument, type TextViewInline } from "nsh/base";
import { t } from "nsh/i18n";

import { chatFileLink, chatMediaType, isChatDocLink } from "../../../packages/protocol/src/chat-media";
import { api, serverUrl } from "./session";
import { Icon, Panel, panelHeight, Row } from "./ui";

/** Something a message brings: a picture, a Waka doc, or another file. */
export type Attachment = { kind: "picture" | "doc" | "file"; name: string; url: string };
type Picture = { src: string; width: number; height: number };

/** The largest a picture gets in the conversation, in points. */
const PICTURE = { width: 280, height: 320 };

export const asFile = (url: string, name: string): Attachment => ({ kind: chatMediaType(name)?.kind === "image" ? "picture" : "file", name, url });

/**
 * The docs and files a reply links, each once, in the order they appear, and the reply without the paragraphs that only name
 * one. The server ends a reply with such a paragraph for every file Waka sends. A link inside code is not one.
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
 * The pictures of the conversation. Their addresses ask for this app's session, which `Image` cannot send, so the app reads
 * them itself. They stay for as long as the conversation does, because its rows are reused while it scrolls.
 */
export function createPictures() {
  const pictures = new Map<string, Signal<Picture | null | undefined>>();
  let closed = false;

  async function read(url: string): Promise<Picture | null> {
    // Only the Waka server may see the session.
    const response = await api(new URL(serverUrl(url)).pathname);
    if (!response.ok) return null;
    const src = URL.createObjectURL(await response.blob());
    const size = closed ? null : await Image.getSize(src).catch(() => null);
    if (size && !closed) return { src, ...size };
    URL.revokeObjectURL(src);
    return null;
  }
  cleanup(() => {
    closed = true;
    for (const picture of pictures.values()) if (picture()) URL.revokeObjectURL(picture()!.src);
  });

  /** undefined while it loads, null when it cannot be shown. */
  return (url: string) => {
    let picture = pictures.get(url);
    if (!picture) {
      const added = signal<Picture | null | undefined>(undefined);
      pictures.set(url, picture = added);
      void read(url).catch(() => null).then((next) => added.set(next));
    }
    return picture();
  };
}

const kindText = ({ kind, name }: Attachment) => kind === "doc" ? t("docs.title") : /\.(\w{1,8})$/.exec(name)?.[1]?.toUpperCase();

/** A doc or a file: its name, and what kind it is. */
const FileRow = (props: { item: Attachment; onPress: () => void }) => (
  <Row
    class="max-w-[400px] overflow-hidden rounded-[20px] border border-border bg-card"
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
      <Scroll style={{ maxHeight: panelHeight() }} contentClass="gap-2.5 px-4 pt-4">
        <Each of={props.files} key={(file) => file.url}>{(file) => <FileRow item={file()} onPress={() => props.onOpen(file().url)} />}</Each>
      </Scroll>
    </Panel>
  );
}

/** What a message brings, each on its own line. */
export function Attachments(props: { of: Attachment[]; picture: ReturnType<typeof createPictures>; onOpen: (url: string) => void }) {
  return (
    <Each of={props.of} key={(item) => item.url}>
      {(item) => {
        const open = () => props.onOpen(item().url);
        const picture = () => item().kind === "picture" ? props.picture(item().url) : null;
        return (
          <If when={picture() !== null} else={<FileRow item={item()} onPress={open} />}>
            <If when={picture()} else={<View class="h-44 w-64 rounded-[20px] bg-muted" />}>
              {(shown) => {
                const width = () => Math.min(PICTURE.width, shown().width, PICTURE.height * shown().width / shown().height);
                return (
                  <Button accessibilityLabel={item().name} onPress={open} class="self-start overflow-hidden rounded-[20px] border border-border bg-muted active:opacity-80 focus-visible:ring-2 focus-visible:ring-link">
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
