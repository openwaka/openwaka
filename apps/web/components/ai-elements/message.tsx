"use client";

import { siteLink } from "@/lib/site-link";
import { cn } from "@/lib/utils";
import { isSameOriginUrl } from "@waka/protocol/web-chat";
import { cjk } from "@streamdown/cjk";
import { math } from "@streamdown/math";
import type { DiagramPlugin } from "@streamdown/mermaid";
import { ChatMedia } from "@/components/chat-media";
import { CommunityUrl } from "@/components/community-url";
import { ChatCode, ChatDocCard, ChatEmail, ChatFileCard, ChatFileLink, ChatLink, ChatTable, mailtoAddress, useReplyLabels } from "@/components/chat-reply-parts";
import { useHtmlTheme } from "@/hooks/use-html-theme";
import { chatFileRefs, chatFileRef, type ChatFileRef } from "@/lib/chat-file-links";
import { chatMediaLink } from "@waka/protocol/chat-media";
import { createContext, memo, useContext, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { defaultComponents, Streamdown, type PluginConfig } from "streamdown";

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

// Streamdown already waits for render() and offers the source on failure, including a failed import.
const mermaid: DiagramPlugin = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid(config) {
    return {
      initialize(next) { config = next; },
      async render(id, source) {
        const { mermaid } = await import("@streamdown/mermaid");
        return mermaid.getMermaid(config).render(id, source);
      },
    };
  },
};

const streamdownPlugins = { cjk, math, mermaid };

/** Streamdown draws the same code panel with plain text until highlighting is ready, or if it fails. */
function useReplyPlugins(text: string | undefined) {
  const [plugins, setPlugins] = useState<PluginConfig>(streamdownPlugins);
  const hasCode = !!text && /```|~~~|<pre\b/i.test(text);
  useEffect(() => {
    if (!hasCode || plugins.code) return;
    void import("@streamdown/code").then(
      ({ code }) => setPlugins({ ...streamdownPlugins, code }),
      () => { /* Keep the readable code and its copy and download buttons. */ },
    );
  }, [hasCode, plugins.code]);
  return plugins;
}

const mermaidOptions = { light: { config: { theme: "default" } }, dark: { config: { theme: "dark" } } } as const;
const DefaultLink = defaultComponents.a;
/** Public Doc links live on this origin when the deployment serves Docs on a separate host. */
const SitesDomain = createContext<string | undefined>(undefined);
const DocsPublicOrigin = createContext<string | null>(null);

/** The server page passes the origin in, because WAKA_DOCS_PUBLIC_ORIGIN can be set at runtime only. */
export function DocsPublicOriginProvider({ origin, sitesDomain, children }: { origin: string | null; sitesDomain?: string; children: ReactNode }) {
  return <DocsPublicOrigin.Provider value={origin}><SitesDomain value={sitesDomain}>{children}</SitesDomain></DocsPublicOrigin.Provider>;
}

type HastNode = { type: string; tagName?: string; value?: string; properties?: { href?: unknown }; children?: HastNode[] };

const DefaultCell = defaultComponents.td;

/**
 * Render same-origin links (such as workspace file downloads, PDF exports, and console pages) as native
 * anchors so they open or download directly. Links to other sites open in a new tab, a doubtful one after a look at its
 * whole address (see ChatLink). What is no web address goes to Streamdown.
 * Images and videos Waka sent show inline. Other files and Waka Docs stay links with their icon wherever they are
 * written; their cards gather at the end of the reply (see ChatFileCards). Email addresses read as text and copy on click.
 */
function MessageLink({
  href,
  className,
  children,
  node,
  ...props
}: ComponentProps<typeof DefaultLink>) {
  const docsOrigin = useContext(DocsPublicOrigin);
  const communityUrl = useContext(CommunityUrl);
  const domain = useContext(SitesDomain);
  const site = href && siteLink(href, domain);
  if (site) return (
    <a className={cn("wrap-anywhere font-medium text-primary underline", className)} data-streamdown="link" href={site.open} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
  if (href === "/api/community") return communityUrl
    ? <a className={cn("wrap-anywhere font-medium text-primary underline", className)} href={communityUrl} target="_blank" rel="noreferrer">{children}</a>
    : null;
  const media = href ? chatMediaLink(href) : null;
  if (href && media) return <ChatMedia result contentType={media.contentType} filename={media.filename} href={href} kind={media.kind}>{children}</ChatMedia>;
  const ref = href ? chatFileRef(href, "", docsOrigin) : null;
  if (ref) {
    return (
      <ChatFileLink className={className} ext={ref.kind === "file" ? ref.ext : undefined} filename={ref.kind === "file" ? ref.filename : undefined} href={ref.href} kind={ref.kind}>
        {children}
      </ChatFileLink>
    );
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
  if (href && /^https?:\/\//i.test(href)) return <ChatLink className={className} href={href} words={nodeText(node as HastNode | undefined)}>{children}</ChatLink>;
  return (
    <DefaultLink className={className} href={href} node={node} {...props}>
      {children}
    </DefaultLink>
  );
}

/** One card for each Doc and file a finished reply links, in the order they first appear. */
function ChatFileCards({ refs }: { refs: ChatFileRef[] }) {
  if (refs.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col items-start gap-2" data-chat-cards="">
      {refs.map((ref) =>
        ref.kind === "file"
          ? <ChatFileCard ext={ref.ext} filename={ref.filename} href={ref.href} key={ref.href} />
          : <ChatDocCard href={ref.href} key={ref.href}>{ref.title}</ChatDocCard>,
      )}
    </div>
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

const streamdownComponents = { a: MessageLink, code: ChatCode, table: ChatTable, td: MessageTableCell };

function MessageResponseBody({ className, components, children, isAnimating, ...props }: MessageResponseProps) {
  const docsOrigin = useContext(DocsPublicOrigin);
  const theme = useHtmlTheme(), labels = useReplyLabels();
  const plugins = useReplyPlugins(children);
  // Cards wait for the finished reply, so they do not jump around while it streams in.
  const refs = useMemo(
    () => (isAnimating || typeof children !== "string" ? [] : chatFileRefs(children, docsOrigin)),
    [children, docsOrigin, isAnimating],
  );
  return (
    <>
      <Streamdown
        className={cn(
          "chat-reply w-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
          className
        )}
        components={components ? { ...streamdownComponents, ...components } : streamdownComponents}
        isAnimating={isAnimating}
        mermaid={mermaidOptions[theme]}
        plugins={plugins}
        tableMaxHeight={0}
        translations={labels}
        {...props}
      >
        {children}
      </Streamdown>
      <ChatFileCards refs={refs} />
    </>
  );
}

export const MessageResponse = memo(
  MessageResponseBody,
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    prevProps.isAnimating === nextProps.isAnimating
);

MessageResponse.displayName = "MessageResponse";
