"use client";

import { cn } from "@/lib/utils";
import { isSameOriginUrl } from "@/lib/web-chat";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { ChatMedia } from "@/components/chat-media";
import { chatMediaLink } from "@/lib/chat-media";
import { memo, type ComponentProps } from "react";
import { defaultComponents, Streamdown } from "streamdown";

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

const streamdownPlugins = { cjk, code, math, mermaid };
const DefaultLink = defaultComponents.a;
const DefaultCell = defaultComponents.td;

/**
 * Render same-origin links (such as workspace file downloads, PDF exports, and console pages) as native
 * anchors so they open or download directly without Streamdown's external-link confirmation modal.
 * External links delegate to Streamdown's default link component and keep its confirmation modal.
 */
function MessageLink({
  href,
  className,
  children,
  node,
  ...props
}: ComponentProps<typeof DefaultLink>) {
  const media = href ? chatMediaLink(href) : null;
  if (href && media) return <ChatMedia contentType={media.contentType} filename={media.filename} href={href} kind={media.kind}>{children}</ChatMedia>;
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

type HastNode = { type: string; value?: string; children?: HastNode[] };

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

const streamdownComponents = { a: MessageLink, td: MessageTableCell };

export const MessageResponse = memo(
  ({ className, components, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn(
        "w-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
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
