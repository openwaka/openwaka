import { Paperclip, Pencil, X } from "lucide-react";

import { useLocale } from "@/lib/i18n";
import type { QueuedMessage } from "@/lib/web-chat-queue";

export function ChatQueue({ items, paused, canSend, canEdit, onAction }: {
  items: QueuedMessage[];
  paused: boolean;
  canSend: boolean;
  canEdit: boolean;
  onAction: (action: "send_now" | "edit" | "remove", item: QueuedMessage) => void;
}) {
  const { t } = useLocale();
  if (!items.length) return null;
  return (
    <section aria-label={t("chatQueueTitle")} className="mb-2 max-h-40 shrink-0 overflow-auto rounded-xl border bg-card text-[13px]">
      {paused && <p role="status" className="px-3 pt-2 text-muted-foreground">{t("chatQueuePaused")}</p>}
      {items.map(item => (
        <div key={item.id} className="flex items-center gap-2 px-3 py-1.5">
          <p className="min-w-0 flex-1 truncate">{item.text || item.files[0]?.filename}</p>
          {!!item.files.length && <span className="inline-flex items-center gap-1 text-muted-foreground" aria-label={t("chatAttachments")}>
            <Paperclip aria-hidden className="size-3" />{item.files.length}</span>}
          <button type="button" className="font-medium disabled:opacity-50" disabled={!canSend}
            onClick={() => onAction("send_now", item)}>{t("chatSendNow")}</button>
          <button type="button" aria-label={t("chatQueueEdit")} className="grid size-8 place-items-center rounded-md hover:bg-muted disabled:opacity-50"
            disabled={!canEdit} onClick={() => onAction("edit", item)}><Pencil aria-hidden className="size-3.5" /></button>
          <button type="button" aria-label={t("chatQueueRemove")} className="grid size-8 place-items-center rounded-md hover:bg-muted"
            onClick={() => onAction("remove", item)}><X aria-hidden className="size-4" /></button>
        </div>
      ))}
    </section>
  );
}
