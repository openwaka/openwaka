"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import type { FileUIPart, UIMessage } from "ai";
import { FileText, Loader2, RotateCcw, X } from "lucide-react";
import * as React from "react";
import { cn } from "cn";

import { ChatMedia } from "@/components/chat-media";
import { chatMediaType } from "@waka/protocol/chat-media";
import { CHAT_UPLOAD_MAX_FILES, CHAT_UPLOAD_MAX_BYTES, CHAT_UPLOAD_PART_BYTES, ChatUploadFailed, uploadChatFile, type ChatUpload } from "@waka/protocol/chat-upload-limits";
import type { InlinePaste } from "@/lib/web-chat-queue";
import { useLocale } from "@/lib/i18n";

type Attachment = {
  id: string;
  name: string;
  status: "uploading" | "ready" | "error";
  reason?: ChatUploadFailed["reason"];
  upload?: ChatUpload;
  retryFile?: File;
  paste?: InlinePaste;
  /** A local object URL for an image thumbnail while composing. */
  preview?: string;
};

/**
 * Files attached in the composer. Each one uploads as soon as it is added; the message sends their links as AI SDK
 * file parts once all are uploaded.
 */
export function useChatAttachments(orgId: string | null | undefined) {
  const [items, setItems] = React.useState<Attachment[]>([]);
  const [skipped, setSkipped] = React.useState(0);
  const controllers = React.useRef(new Map<string, AbortController>());
  const staged = React.useRef(new Set<string>());
  const release = React.useCallback(async (id: string) => {
    controllers.current.get(id)?.abort();
    if (!orgId || !staged.current.delete(id)) return;
    // A crash or failed cleanup still falls back to the server's expiration sweep.
    await fetch(`/api/orgs/${encodeURIComponent(orgId)}/uploads?upload=${encodeURIComponent(id)}`, {
      method: "DELETE", keepalive: true, signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
  }, [orgId]);
  const previews = React.useRef(new Set<string>());

  React.useEffect(() => () => {
    for (const controller of controllers.current.values()) controller.abort();
    for (const id of staged.current) void release(id);
    for (const url of previews.current) URL.revokeObjectURL(url);
  }, [release]);

  const update = React.useCallback((id: string, change: Partial<Attachment>) =>
    setItems(current => current.map(item => item.id === id ? { ...item, ...change } : item)), []);

  // The count the next add sees, kept outside state so uploads start once (an updater may run twice).
  const count = React.useRef(0);
  React.useEffect(() => {
    count.current = items.length;
  }, [items.length]);

  const upload = React.useCallback((id: string, file: File, inputMethod: "picker" | "drop" | "paste" | "retry" = "retry") => {
    if (!orgId || controllers.current.has(id)) return;
    const controller = new AbortController();
    controllers.current.set(id, controller);
    update(id, { status: "uploading", retryFile: undefined });
    const group = file.type.split("/")[0];
    const fileClass = group === "image" || group === "video" || group === "audio" || group === "text" ? group : file.type === "application/pdf" ? "pdf" : "other";
    const props = { org_id: orgId, input_method: inputMethod, file_class: fileClass,
      size_band: file.size < 1024 ** 2 ? "under_1mb" : file.size <= 5 * 1024 ** 2 ? "1_to_5mb" : "over_5mb" } as const;
    if (inputMethod === "retry") trackProductEvent("waka_recovery_action_taken", { org_id: orgId, action: "retry", failure_class: "upload", surface: "chat" });
    if (file.size <= CHAT_UPLOAD_MAX_BYTES) trackProductEvent("waka_upload_started", props);
    if (file.size > CHAT_UPLOAD_PART_BYTES && file.size <= CHAT_UPLOAD_MAX_BYTES) staged.current.add(id);
    void uploadChatFile(orgId, file, { id, signal: controller.signal })
      .then(result => {
        staged.current.delete(id);
        trackProductEvent("waka_upload_finished", { ...props, outcome: "accepted" });
        update(id, { status: "ready", upload: result });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          trackProductEvent("waka_upload_finished", { ...props, outcome: "cancelled" });
          return;
        }
        const reason = error instanceof ChatUploadFailed ? error.reason : "failed";
        trackProductEvent("waka_upload_finished", { ...props, outcome: "failed", reason: error instanceof TypeError ? "network" : reason === "conflict" ? "failed" : reason });
        update(id, { status: "error", reason, retryFile: reason === "too_large" || reason === "conflict" ? undefined : file });
      })
      .finally(() => controllers.current.delete(id));
  }, [orgId, update]);

  const add = React.useCallback((files: Iterable<File>, method: "picker" | "paste" | "drop" = "picker", paste?: InlinePaste) => {
    if (!orgId) return;
    const list = [...files];
    if (!list.length) return;
    const room = Math.max(0, CHAT_UPLOAD_MAX_FILES - count.current);
    if (list.length > room) setSkipped(current => current + list.length - room);
    const added = list.slice(0, room).map(file => {
      const preview = file.type.startsWith("image/") && file.type !== "image/svg+xml" ? URL.createObjectURL(file) : undefined;
      if (preview) previews.current.add(preview);
      return { item: { id: crypto.randomUUID(), name: file.name || "file", status: "uploading", preview, paste } satisfies Attachment, file };
    });
    count.current += added.length;
    setItems(current => [...current, ...added.map(({ item }) => item)]);
    for (const { item, file } of added) upload(item.id, file, method);
  }, [orgId, upload]);

  const remove = React.useCallback((id: string) => {
    void release(id);
    setItems(current => current.filter(item => {
      if (item.id !== id) return true;
      if (item.preview) {
        URL.revokeObjectURL(item.preview);
        previews.current.delete(item.preview);
      }
      return false;
    }));
  }, [release]);

  /** Empty the composer after sending. Uploaded files stay in the workspace; local previews are released. */
  const clear = React.useCallback(() => {
    setSkipped(0);
    setItems(current => {
      for (const item of current) {
        if (!item.preview) continue;
        URL.revokeObjectURL(item.preview);
        previews.current.delete(item.preview);
      }
      return [];
    });
  }, []);

  /** Put a failed send's files back so the member can send them again. */
  const restore = React.useCallback((parts: FileUIPart[]) => {
    count.current = parts.length;
    setItems(parts.map((part): Attachment => ({
      id: crypto.randomUUID(), name: part.filename ?? "file", status: "ready",
      upload: { url: part.url, filename: part.filename ?? "file", mediaType: part.mediaType, size: 0 },
    })));
  }, []);

  const files: FileUIPart[] = items.flatMap(item => item.status === "ready" && item.upload
    ? [{ type: "file", url: item.upload.url, filename: item.upload.filename, mediaType: item.upload.mediaType }]
    : []);
  return { items, files, skipped, acknowledgeSkipped: () => setSkipped(0),
    blocked: skipped > 0 || items.some(item => item.status !== "ready"), add, retry: upload, remove, clear, restore };
}

/** The files attached in the composer, above the text box. */
export function ComposerAttachments({ items, skipped, onAcknowledgeSkipped, onRemove, onRetry, onInline }: {
  onInline: (id: string, paste: InlinePaste) => void;
  items: Attachment[]; skipped: number; onAcknowledgeSkipped: () => void; onRetry: (id: string, file: File) => void; onRemove: (id: string) => void;
}) {
  const { t } = useLocale();
  if (!items.length && !skipped) return null;
  return (
    <div className="flex flex-col gap-1.5 px-3 pt-3">
      {items.length > 0 && (
        <ul aria-label={t("chatAttachments")} className="flex flex-wrap gap-2">
          {items.map(item => (
            <li key={item.id} className="relative flex h-14 max-w-56 items-center gap-2 rounded-xl border border-border bg-muted/60 pr-8 pl-1.5" data-status={item.status}>
              {item.preview ? (
                // eslint-disable-next-line @next/next/no-img-element -- local object URL preview
                <img alt="" className="size-11 shrink-0 rounded-lg object-cover" src={item.preview} />
              ) : (
                <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground">
                  <FileText aria-hidden className="size-5" />
                </span>
              )}
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[13px] font-medium text-foreground">{item.name}</span>
                {item.paste && <button type="button" className="text-left text-xs font-medium hover:underline"
                  onClick={() => onInline(item.id, item.paste!)}>{t("chatKeepInline")}</button>}
                <span className={item.status === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={item.status === "error" ? "alert" : undefined}>
                  {item.status === "uploading" ? (
                    <span className="inline-flex items-center gap-1"><Loader2 aria-hidden className="size-3 animate-spin" />{t("chatAttachmentUploading")}</span>
                  ) : item.status === "error" ? t(item.reason === "too_large" ? "chatAttachmentTooLarge" : item.reason === "quota" ? "chatAttachmentQuota" : item.reason === "conflict" ? "chatAttachmentConflict" : "chatAttachmentFailed") : null}
                </span>
              </span>
              {item.retryFile && (
                <button type="button" aria-label={t("chatAttachmentRetry", { name: item.name })}
                  title={t("chatAttachmentRetry", { name: item.name })}
                  className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-background focus-visible:outline-2"
                  onClick={() => item.retryFile && onRetry(item.id, item.retryFile)}>
                  <RotateCcw aria-hidden className="size-3.5" />
                </button>
              )}
              <button
                aria-label={t("chatAttachmentRemove", { name: item.name })}
                className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => onRemove(item.id)}
                type="button"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {skipped > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <p role="alert" className="text-destructive">{t("chatAttachmentTooMany", { count: CHAT_UPLOAD_MAX_FILES, skipped })}</p>
          <button type="button" className="underline" onClick={onAcknowledgeSkipped}>{t("chatAttachmentSkip")}</button>
        </div>
      )}
    </div>
  );
}

/** The file parts of a user message. */
export function fileParts(message: UIMessage): FileUIPart[] {
  return message.parts.filter((part): part is FileUIPart => part.type === "file");
}

/** Files the member sent, in their message bubble: images and videos shown, other files as download links. */
export function UserAttachments({ files, theirs = false }: { files: FileUIPart[]; theirs?: boolean }) {
  if (!files.length) return null;
  return (
    <div className={cn("flex max-w-[85%] flex-col gap-1", theirs ? "items-start" : "items-end")}>
      {files.map((file, index) => {
        const name = file.filename ?? "file";
        const media = chatMediaType(name);
        return media ? (
          <ChatMedia key={index} contentType={media.contentType} filename={name} href={file.url} kind={media.kind}>{name}</ChatMedia>
        ) : (
          <a key={index} className="flex max-w-full items-center gap-2 rounded-xl border border-border bg-muted px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/70" download={name} href={file.url}>
            <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{name}</span>
          </a>
        );
      })}
    </div>
  );
}
