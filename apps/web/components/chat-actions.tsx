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
import { ContextMenu, ContextMenuTrigger, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
export const UNDO_MS = 8_000;

type Focus = (id: string) => HTMLElement | null | undefined;
type Asking = { about: "rename" | "delete"; row: ChatRow };

/** Whether the member sees this conversation's row now, in the sidebar or in a drawer. */
function rowShows(id: string) {
  const row = document.querySelector(`a[data-chat="${id}"]`), list = row?.closest("[data-chat-list]");
  if (!row || !list) return false;
  const { top, bottom, height } = row.getBoundingClientRect(), room = list.getBoundingClientRect();
  return height > 0 && top >= room.top && bottom <= room.bottom;
}

/**
 * What the member can do with a conversation, the same everywhere. `menu` stands beside each, `context` opens the same choices
 * with the other mouse button, and `dialogs` stand once for all of them. `focus` finds what gets the focus once a row has moved
 * or gone.
 */
export function useChatActions({ onDeleted, focus }: { onDeleted: (row: ChatRow) => void; focus: Focus }) {
  const { t } = useLocale();
  const { keep, show, putAway } = useChatWorkspace();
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
  /** False when the server did not take the title. The dialog says so while it is still open. */
  async function rename(row: ChatRow, title: string) {
    const taken = !!await keep(row.id, { title });
    if (!taken) void reload();
    return taken;
  }
  /**
   * The row stands elsewhere now, and its menu with it, so the focus goes after it. Without its button the menu gives the focus
   * to something the member used before, and Undo can show a moment later, so this holds on until the member does something.
   */
  const refocus = (id: string) => {
    const button = document.querySelector("[data-slot=dropdown-menu-trigger][aria-expanded=true]"), fromMenu = !!document.activeElement?.closest("[role=menu]");
    let left = 20;
    const stop = () => {
      window.clearInterval(timer);
      window.removeEventListener("keydown", stop, true);
      window.removeEventListener("pointerdown", stop, true);
    };
    const timer = window.setInterval(() => {
      const at = document.activeElement;
      if (!left--) return stop();
      if (button?.isConnected || at?.closest("[role=menu]")) return;
      if (fromMenu || !at || at === document.body) focus(id)?.focus();
    }, 30);
    window.addEventListener("keydown", stop, true);
    window.addEventListener("pointerdown", stop, true);
  };

  /** Puts it away at once and offers the way back for a moment: where its row stood, or in a note when that does not show. */
  async function archive(row: ChatRow) {
    const note = `archived:${row.id}`, wasOpen = open?.id === row.id;
    let undone = false;
    const back = () => {
      const here = window.location.pathname === "/chat" && openChat(new URLSearchParams(window.location.search));
      // Not when the member has gone on to something else.
      if (wasOpen && here && !here.id && !here.fresh) show({ id: row.id, fresh: false });
    };
    const undo = () => {
      undone = true;
      putAway(row.id, null);
      back();
      void change(row, { archived: false });
      refocus(row.id);
    };
    const tell = () => {
      toast(t("chatArchivedNote", { title: row.title }), {
        id: note, duration: UNDO_MS, classNames: { title: "line-clamp-2 [overflow-wrap:anywhere]" },
        action: { label: t("skillsUndo"), onClick: undo },
      });
    };
    const inPlace = rowShows(row.id), kept = keep(row.id, { archived: true });
    if (inPlace) putAway(row.id, { row, undo, tell });
    else tell();
    if (wasOpen) show({ fresh: false });
    refocus(row.id);
    const job = await kept;
    if (undone || job?.archivedAt) return;
    // Refused, or something in it waits for the member's answer by now, so it stays.
    putAway(row.id, null);
    if (job) toast.dismiss(note);
    else refuse(note);
    back();
  }

  const choices = (row: ChatRow, align?: "start") => (
    <DropdownMenuContent align={align} className="max-md:*:min-h-11">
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
  );
  const menu = (row: ChatRow, trigger: Pick<React.ComponentProps<typeof DropdownMenuTrigger>, "className" | "tabIndex">) => (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label={t("chatRowActions", { title: row.title })} {...trigger}><Ellipsis aria-hidden className="size-4" /></DropdownMenuTrigger>
      {choices(row)}
    </DropdownMenu>
  );
  const context = (row: ChatRow, link: React.ReactElement) => <ContextMenu><ContextMenuTrigger render={link} />{choices(row, "start")}</ContextMenu>;
  const close = () => setAsking(null);
  const dialogs = (
    <>
      <RenameChat row={asking?.about === "rename" ? asking.row : null} onClose={close} onSave={rename} onLost={() => refuse()} focus={focus} />
      <DeleteChat row={asking?.about === "delete" ? asking.row : null} onClose={close} onDeleted={onDeleted} focus={focus} />
    </>
  );
  return { menu, context, dialogs };
}

/** The last row a dialog was about. Its words stay while the dialog closes. */
function useShown(row: ChatRow | null) {
  const [shown, setShown] = React.useState(row);
  if (row && row !== shown) setShown(row);
  return row ?? shown;
}

/** Asks for another title. Only the member sees it. It closes once the server has the title, so a name that was not saved stays in the box. */
function RenameChat({ row, onClose, onSave, onLost, focus }: {
  row: ChatRow | null; onClose: () => void; onSave: (row: ChatRow, title: string) => Promise<boolean>;
  /** It was not saved, and the dialog is closed already. */
  onLost: () => void;
  focus: Focus;
}) {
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
        {shown ? <RenameForm key={shown.id} title={shown.title} field={field} onClose={onClose} onSave={(title) => onSave(shown, title)} onLost={onLost} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ title: before, field, onClose, onSave, onLost }: {
  title: string; field: React.RefObject<HTMLInputElement | null>; onClose: () => void; onSave: (title: string) => Promise<boolean>; onLost: () => void;
}) {
  const { t } = useLocale();
  const [title, setTitle] = React.useState(before);
  const [state, setState] = React.useState<"saving" | "failed" | null>(null);
  const open = React.useRef(true);
  React.useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const words = title.replace(/\s+/g, " ").trim(), id = React.useId();
  return (
    <form className="grid gap-4" onSubmit={async (event) => {
      event.preventDefault();
      if (!words || state === "saving") return;
      if (words === before) return onClose();
      setState("saving");
      const saved = await onSave(words);
      if (!open.current) return saved ? undefined : onLost();
      if (saved) return onClose();
      setState("failed");
      field.current?.focus();
    }}>
      <div className="grid gap-2">
        <label htmlFor={id} className="text-sm font-medium">{t("chatRenameName")}</label>
        <Input ref={field} id={id} value={title} maxLength={TITLE_CHARS} autoComplete="off" readOnly={state === "saving"} aria-invalid={state === "failed" || undefined}
          aria-describedby={state === "failed" ? `${id}-error` : undefined} onChange={(event) => { setTitle(event.target.value); setState(null); }} />
        {state === "failed" ? <p id={`${id}-error`} role="alert" className="text-2sm text-destructive">{t("chatChangeError")}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={!words || state === "saving"}>{t("save")}</Button>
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
  const [failed, setFailed] = React.useState<string | null>(null);
  const shown = useShown(row);
  const tasks = shown?.job?.cancels ?? 0;
  const removed = React.useRef(false);

  async function remove() {
    if (!row || !orgId || busy) return;
    removed.current = false;
    setBusy(true);
    setFailed(null);
    const { status } = await sendJson(`/api/orgs/${orgId}/jobs/${row.id}`, "DELETE");
    setBusy(false);
    // Another tab may have deleted it before.
    if (status !== 200 && status !== 404) return setFailed(row.id);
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
    <AlertDialog open={row !== null} onOpenChange={(next) => { if (next || busy) return; setFailed(null); onClose(); }}>
      <AlertDialogContent finalFocus={() => removed.current && shown && focus(shown.id) || true}>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("chatDeleteTitle", { title: shown?.title ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>{t(tasks > 1 ? "chatDeleteTasks" : tasks ? "chatDeleteTask" : "chatDeleteBody", { count: tasks })}</AlertDialogDescription>
          {shown && failed === shown.id ? <p role="alert" className="text-2sm text-destructive">{t("chatDeleteError")}</p> : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={busy} onClick={() => void remove()}>{t("delete")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
