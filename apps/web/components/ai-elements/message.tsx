"use client";

import { cn } from "@/lib/utils";
import { isSameOriginUrl } from "@/lib/web-chat";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { ChatMedia } from "@/components/chat-media";
import { ChatDocCard, ChatEmail, ChatFileCard, mailtoAddress } from "@/components/chat-reply-parts";
import { chatFileLink, chatMediaLink, isChatDocLink } from "@/lib/chat-media";
import { createContext, memo, useContext, type ComponentProps, type ReactNode } from "react";
import { defaultComponents, Streamdown } from "streamdown";

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

const streamdownPlugins = { cjk, code, math, mermaid };
const DefaultLink = defaultComponents.a;
const DefaultParagraph = defaultComponents.p;
/** Public Doc links live on this origin when the deployment serves Docs on a separate host. */
const DocsPublicOrigin = createContext<string | null>(null);

/** The server page passes the origin in, because WAKA_DOCS_PUBLIC_ORIGIN can be set at runtime only. */
export function DocsPublicOriginProvider({ origin, children }: { origin: string | null; children: ReactNode }) {
  return <DocsPublicOrigin.Provider value={origin}>{children}</DocsPublicOrigin.Provider>;
}

/** True inside a paragraph that holds nothing but file and Doc links: those links render as cards. */
const CardParagraph = createContext(false);

type HastNode = { type: string; tagName?: string; value?: string; properties?: { href?: unknown }; children?: HastNode[] };

function cardHref(href: string, docsOrigin: string | null): boolean {
  if (isChatDocLink(href, undefined, docsOrigin)) return true;
  const file = chatFileLink(href);
  return Boolean(file && !chatMediaLink(href));
}

/** A paragraph of only file or Doc links (with line breaks between them) becomes a stack of cards. */
function isCardParagraph(node: HastNode | undefined, docsOrigin: string | null): boolean {
  const children = node?.children ?? [];
  let links = 0;
  for (const child of children) {
    if (child.type === "text" && !child.value?.trim()) continue;
    if (child.type === "element" && child.tagName === "br") continue;
    if (child.type === "element" && child.tagName === "a" && typeof child.properties?.href === "string" && cardHref(child.properties.href, docsOrigin)) {
      links++;
      continue;
    }
    return false;
  }
  return links > 0;
}

function MessageParagraph({ node, className, children, ...props }: ComponentProps<typeof DefaultParagraph>) {
  const docsOrigin = useContext(DocsPublicOrigin);
  if (!isCardParagraph(node as HastNode | undefined, docsOrigin)) {
    return <DefaultParagraph className={className} node={node} {...props}>{children}</DefaultParagraph>;
  }
  return (
    <CardParagraph.Provider value={true}>
      <div className="my-3 flex flex-col items-start gap-2 [&>br]:hidden" data-chat-cards="">{children}</div>
    </CardParagraph.Provider>
  );
}
const DefaultCell = defaultComponents.td;

/**
 * Render same-origin links (such as workspace file downloads, PDF exports, and console pages) as native
 * anchors so they open or download directly without Streamdown's external-link confirmation modal.
 * External links delegate to Streamdown's default link component and keep its confirmation modal.
 * Images and videos Waka sent show inline; other files and Waka Docs become cards when they stand alone in a
 * paragraph. Email addresses read as text and copy on click.
 */
function MessageLink({
  href,
  className,
  children,
  node,
  ...props
}: ComponentProps<typeof DefaultLink>) {
  const asCard = useContext(CardParagraph);
  const media = href ? chatMediaLink(href) : null;
  if (href && media) return <ChatMedia contentType={media.contentType} filename={media.filename} href={href} kind={media.kind}>{children}</ChatMedia>;
  if (href && asCard) {
    const file = chatFileLink(href);
    if (file) return <ChatFileCard ext={file.ext} filename={file.filename} href={href} />;
    return <ChatDocCard href={href}>{children}</ChatDocCard>;
  }
  const email = mailtoAddress(href);
  if (email) return <ChatEmail address={email}>{children}</ChatEmail>;
  if (href && isSameOriginUrl(href)) {
    return (
      <a
        className={cn("wrap-anywhere font-medium text-primary underline", className)}
        data-streamdown="link"
        href={href}
        {...props}
      >
        {children}
      </a>
    );
  }
  return (
    <DefaultLink className={className} href={href} node={node} {...props}>
      {children}
    </DefaultLink>
  );
}

function nodeText(node: HastNode | undefined): string {
  return node?.value ?? node?.children?.map(nodeText).join("") ?? "";
}

/**
 * Reserve a readable width for each cell. An auto-layout table otherwise squeezes Chinese text and phone numbers
 * to a few characters per line before it lets the table scroll. Wide characters count as two.
 */
function cellMinWidth(text: string): string {
  const width = text.trim().replace(/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/g, "00").length;
  return `calc(${Math.min(width, 24)}ch + 2 * var(--table-cell-x))`;
}

function MessageTableCell({ node, style, ...props }: ComponentProps<typeof DefaultCell>) {
  return <DefaultCell node={node} style={{ minWidth: cellMinWidth(nodeText(node as HastNode | undefined)), ...style }} {...props} />;
}

const streamdownComponents = { a: MessageLink, p: MessageParagraph, td: MessageTableCell };

export const MessageResponse = memo(
  ({ className, components, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn(
        "chat-reply w-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className
      )}
      components={components ? { ...streamdownComponents, ...components } : streamdownComponents}
      plugins={streamdownPlugins}
      tableMaxHeight={0}
      {...props}
    />
  ),
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    prevProps.isAnimating === nextProps.isAnimating
);

MessageResponse.displayName = "MessageResponse";
