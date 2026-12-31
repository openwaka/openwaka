"use client";

import * as React from "react";
import { Archive, ArchiveRestore, Ellipsis, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useChats, useChatWorkspace } from "@/components/chat-workspace";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { sendJson } from "@/lib/api/real-client";
import { chatHref, openChat, type ChatRow } from "@/lib/conversations";
import { useLocale } from "@/lib/i18n";
import { usePlaceJob } from "@/lib/org-data";
import type { JobChange } from "@waka/protocol/api";

/** The server cuts a longer title. */
const TITLE_CHARS = 80;
/** How long the way back from the archive is offered. */
const UNDO_MS = 8_000;

type Focus = (id: string) => HTMLElement | null | undefined;
type Asking = { about: "rename" | "delete"; row: ChatRow };

/**
 * What the member can do with a conversation, the same everywhere. `menu` stands beside each, and `dialogs` once for all of
 * them. `focus` finds what gets the focus once a row has moved or gone.
 */
export function useChatActions({ onDeleted, focus }: { onDeleted: (row: ChatRow) => void; focus: Focus }) {
  const { t } = useLocale();
  const { keep, show } = useChatWorkspace();
  const { open, reload } = useChats();
  const [asking, setAsking] = React.useState<Asking | null>(null);

  function refuse(id?: string) {
    toast.error(t("chatChangeError"), { id, action: undefined, duration: UNDO_MS });
    // It may be gone.
    void reload();
  }
  async function change(row: ChatRow, to: JobChange) {
    if (!await keep(row.id, to)) refuse();
  }
  /** The row stands elsewhere now, and its menu with it. */
  const refocus = (id: string) => window.setTimeout(() => {
    if (document.activeElement === document.body) focus(id)?.focus();
  });

  /** Puts it away at once and offers the way back for a moment. */
  async function archive(row: ChatRow) {
    const note = `archived:${row.id}`, wasOpen = open?.id === row.id;
    let undone = false;
    const back = () => {
      const here = window.location.pathname === "/chat" && openChat(new URLSearchParams(window.location.search));
      // Not when the member has gone on to something else.
      if (wasOpen && here && !here.id && !here.fresh) show({ id: row.id, fresh: false });
    };
    const kept = keep(row.id, { archived: true });
    if (wasOpen) show({ fresh: false });
    refocus(row.id);
    toast(t("chatArchivedNote", { title: row.title }), {
      id: note, duration: UNDO_MS, classNames: { title: "line-clamp-2 [overflow-wrap:anywhere]", actionButton: "max-sm:!h-11 max-sm:!min-w-11 max-sm:!justify-center" },
      action: { label: t("skillsUndo"), onClick: () => {
        undone = true;
        back();
        void change(row, { archived: false });
      } },
    });
    const job = await kept;
    if (undone || job?.archivedAt) return;
    // Refused, or something in it waits for the member's answer by now, so it stays.
    if (job) toast.dismiss(note);
    else refuse(note);
    back();
  }

  const menu = (row: ChatRow, trigger: Pick<React.ComponentProps<typeof DropdownMenuTrigger>, "className" | "tabIndex">) => (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label={t("chatRowActions", { title: row.title })} {...trigger}><Ellipsis aria-hidden className="size-4" /></DropdownMenuTrigger>
      <DropdownMenuContent className="max-md:*:min-h-11">
        <DropdownMenuItem onClick={() => setAsking({ about: "rename", row })}><Pencil />{t("chatRename")}</DropdownMenuItem>
        {row.archivedAt ? (
          <DropdownMenuItem onClick={() => { void change(row, { archived: false }); refocus(row.id); }}><ArchiveRestore />{t("chatUnarchive")}</DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem onClick={() => { void change(row, { pinned: !row.pinnedAt }); refocus(row.id); }}>{row.pinnedAt ? <PinOff /> : <Pin />}{t(row.pinnedAt ? "chatUnpin" : "chatPin")}</DropdownMenuItem>
            {/* What waits for an answer has to be found, so the server would keep it in the list. */}
            {row.mark === "asks" ? null : <DropdownMenuItem onClick={() => void archive(row)}><Archive />{t("chatArchive")}</DropdownMenuItem>}
          </>
        )}
        <DropdownMenuItem variant="destructive" onClick={() => setAsking({ about: "delete", row })}><Trash2 className="text-destructive" />{t("delete")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const close = () => setAsking(null);
  const dialogs = (
    <>
      <RenameChat row={asking?.about === "rename" ? asking.row : null} onClose={close} onSave={(row, title) => void change(row, { title })} focus={focus} />
      <DeleteChat row={asking?.about === "delete" ? asking.row : null} onClose={close} onDeleted={onDeleted} focus={focus} />
    </>
  );
  return { menu, dialogs };
}

/** The last row a dialog was about. Its words stay while the dialog closes. */
function useShown(row: ChatRow | null) {
  const [shown, setShown] = React.useState(row);
  if (row && row !== shown) setShown(row);
  return row ?? shown;
}

/** Asks for another title. Only the member sees it. */
function RenameChat({ row, onClose, onSave, focus }: { row: ChatRow | null; onClose: () => void; onSave: (row: ChatRow, title: string) => void; focus: Focus }) {
  const { t } = useLocale();
  const shown = useShown(row);
  const field = React.useRef<HTMLInputElement>(null);
  return (
    <Dialog open={row !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent initialFocus={() => { field.current?.select(); return field.current; }} finalFocus={() => (shown && focus(shown.id)) || true}>
        <DialogHeader>
          <DialogTitle>{t("chatRenameTitle")}</DialogTitle>
          {shown?.job?.task ? <DialogDescription>{t("chatRenameTask")}</DialogDescription> : null}
        </DialogHeader>
        {shown ? <RenameForm key={shown.id} title={shown.title} field={field} onClose={onClose} onSave={(title) => onSave(shown, title)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ title: before, field, onClose, onSave }: { title: string; field: React.RefObject<HTMLInputElement | null>; onClose: () => void; onSave: (title: string) => void }) {
  const { t } = useLocale();
  const [title, setTitle] = React.useState(before);
  const words = title.replace(/\s+/g, " ").trim(), id = React.useId();
  return (
    <form className="grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      if (!words) return;
      onClose();
      if (words !== before) onSave(words);
    }}>
      <div className="grid gap-2">
        <label htmlFor={id} className="text-sm font-medium">{t("chatRenameName")}</label>
        <Input ref={field} id={id} value={title} maxLength={TITLE_CHARS} autoComplete="off" onChange={(event) => setTitle(event.target.value)} />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={!words}>{t("save")}</Button>
      </DialogFooter>
    </form>
  );
}

/** Asks first and says what else ends. The server cancels the member's own scheduled tasks with the conversation. */
function DeleteChat({ row, onClose, onDeleted, focus }: { row: ChatRow | null; onClose: () => void; onDeleted: (row: ChatRow) => void; focus: Focus }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { open, reload } = useChats();
  const { forget } = useChatWorkspace();
  const place = usePlaceJob();
  const [busy, setBusy] = React.useState(false);
  const shown = useShown(row);
  const tasks = shown?.job?.cancels ?? 0;
  const removed = React.useRef(false);

  async function remove() {
    if (!row || !orgId || busy) return;
    removed.current = false;
    setBusy(true);
    const { status } = await sendJson(`/api/orgs/${orgId}/jobs/${row.id}`, "DELETE");
    setBusy(false);
    // Another tab may have deleted it before.
    if (status !== 200 && status !== 404) {
      toast.error(t("chatDeleteError"));
      return;
    }
    if (status === 200) onDeleted(row);
    removed.current = true;
    onClose();
    if (open?.id === row.id) window.history.replaceState(null, "", chatHref({ fresh: false }));
    forget(row.id);
    place(orgId, row.id, null);
    // A teammate's task goes on without the conversation about it.
    void reload();
  }

  return (
    <AlertDialog open={row !== null} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <AlertDialogContent finalFocus={() => removed.current && shown && focus(shown.id) || true}>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("chatDeleteTitle", { title: shown?.title ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>{t(tasks > 1 ? "chatDeleteTasks" : tasks ? "chatDeleteTask" : "chatDeleteBody", { count: tasks })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={busy} onClick={() => void remove()}>{t("delete")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
