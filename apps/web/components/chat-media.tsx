"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import dynamic from "next/dynamic";
import { useState, useRef, type ReactNode } from "react";

import { DICTIONARY, useOptionalLocale, type TranslationKey } from "@/lib/i18n";

// Loaded only when someone opens a preview, so chats without media don't download it.
const ChatMediaLightbox = dynamic(() => import("./chat-media-lightbox"), { ssr: false });

export type ChatMediaLabels = { preview: string; close: string; zoomIn: string; zoomOut: string };

function useLabels(filename: string): ChatMediaLabels {
  const locale = useOptionalLocale();
  const dict: Record<string, string> = DICTIONARY[locale] ?? DICTIONARY.en;
  const t = (key: TranslationKey) => dict[key] ?? DICTIONARY.en[key];
  return {
    preview: t("chatMediaPreview").replace("{name}", filename),
    close: t("chatMediaClose"),
    zoomIn: t("chatMediaZoomIn"),
    zoomOut: t("chatMediaZoomOut"),
  };
}

/**
 * An image or video Waka sent to web chat, shown in the reply with its filename link kept below for download.
 * Clicking the image, or the expand button on a video, opens it in a full-window preview.
 * Spans with block display keep the markup valid inside the paragraph Streamdown wraps the link in.
 */
export function ChatMedia({ href, kind, contentType, filename, children, result = false }: {
  href: string; kind: "image" | "video"; contentType: string; filename: string; children?: ReactNode; result?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const failed = useRef<string | null>(null);
  function previewFailed() {
    if (failed.current === href) return;
    failed.current = href;
    trackProductEvent("waka_file_preview_failed", { file_class: kind, reason: "load_error", fallback: "download_link" });
  }
  const labels = useLabels(filename);
  return (
    <span className="my-2 block" data-chat-media={kind}>
      {kind === "image" ? (
        <button
          aria-label={labels.preview}
          className="block w-fit cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={() => setOpen(true)}
          type="button"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- private, cookie-authenticated file; not for next/image */}
          <img
            alt={filename}
            className="block max-h-96 max-w-full rounded-lg border border-border bg-muted object-contain"
            decoding="async"
            loading="lazy"
            onError={previewFailed}
            src={href}
          />
        </button>
      ) : (
        <span className="relative block w-fit">
          <video
            aria-label={filename}
            className="block max-h-96 max-w-full rounded-lg border border-border bg-black"
            controls
            playsInline
            preload="metadata"
            onError={previewFailed}
            src={href}
          />
          <button
            aria-label={labels.preview}
            className="absolute top-2 right-2 rounded-md bg-black/60 p-1.5 text-white hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => setOpen(true)}
            title={labels.preview}
            type="button"
          >
            <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="16">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          </button>
        </span>
      )}
      <a className="mt-1 inline-block wrap-anywhere text-sm font-medium text-primary underline" data-streamdown="link" onClick={result ? () => trackProductEvent("waka_result_action", { action: "download", object_kind: "file", surface: "chat", evidence: "requested" }) : undefined} download={filename} href={href}>
        {children}
      </a>
      {open && (
        <ChatMediaLightbox
          contentType={contentType}
          filename={filename}
          href={href}
          kind={kind}
          labels={labels}
          onClose={() => setOpen(false)}
        />
      )}
    </span>
  );
}
