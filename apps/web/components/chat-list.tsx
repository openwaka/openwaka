"use client";

import * as React from "react";
import Link from "next/link";
import { Ellipsis, Loader2, MessagesSquare, SquarePen, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { useChats, useChatWorkspace, MAIN_CHAT } from "@/components/chat-workspace";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { WakaMark } from "@/components/waka-mark";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { sendJson } from "@/lib/api/real-client";
import { chatGroups, chatHref, waitingMark, type ChatMark, type ChatRow } from "@/lib/conversations";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { Job } from "@waka/protocol/api";

type Surface = "column" | "sheet" | "header";

const GROUP = { today: "chatGroupToday", yesterday: "chatGroupYesterday", week: "chatGroupWeek", older: "chatGroupOlder" } as const satisfies Record<string, TranslationKey>;
const MARK = { working: "chatMarkWorking", asks: "chatMarkAsks", unread: "chatMarkUnread" } as const satisfies Record<ChatMark, TranslationKey>;

/** Waka works there, waits for the member, or wrote something new. The spinner differs in shape, so the dots need no legend. */
function Mark({ mark, className }: { mark: ChatMark; className?: string }) {
  const { t } = useLocale();
  if (mark === "working") return <Loader2 role="img" aria-label={t(MARK.working)} className={cn("size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none", className)} />;
  return <span role="img" aria-label={t(MARK[mark])} className={cn("mx-0.5 size-2 shrink-0 rounded-full", mark === "asks" ? "bg-warning-dot" : "bg-primary", className)} />;
}

const mainRow = (title: string, mark: ChatMark | null): ChatRow => ({ id: MAIN_CHAT, title, at: "", mark, job: null });

/** How the main chat stands: from this page while it is still there, else from the server. */
function useMainMark(open: boolean) {
  const { live, mainMark } = useChatWorkspace();
  return live.get(MAIN_CHAT)?.running ? "working" : open ? null : mainMark;
}

function useChatEvents(surface: Surface) {
  const { orgId } = useWorkbenchOrg();
  return (action: "new" | "open" | "delete", row?: ChatRow) => trackProductEvent("waka_chat_list_used", {
    org_id: orgId, action, surface, ...(row && { target: row.id === MAIN_CHAT ? "main" : "other", indicator: row.mark ?? "none" }),
  });
}

/**
 * The member's conversations, beside the chat on a wide screen and in a sheet on a narrow one: a new one, the main chat, then
 * the others with the latest first. Reads the address, so it must sit inside a Suspense boundary.
 */
export function ChatList({ surface, onNavigate }: { surface: "column" | "sheet"; onNavigate?: (write: boolean) => void }) {
  const { t } = useLocale();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const workspace = useChatWorkspace();
  const chats = useChats();
  const { open, rows, jobs, failed, reload } = chats;
  const track = useChatEvents(surface);
  const [deleting, setDeleting] = React.useState<ChatRow | null>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const labels = React.useId();
  const main = mainRow(t("chatMain"), useMainMark(!open.id));
  const current = open.fresh ? null : open.id ?? MAIN_CHAT;
  // The rows are one stop for Tab, and the arrow keys move between them. The row that had the focus last keeps the stop.
  const [stop, setStop] = React.useState<string | null>(null);
  const ids = [MAIN_CHAT, ...rows.map(({ id }) => id)];
  const tabStop = [stop, current].find((id) => id !== null && ids.includes(id)) ?? MAIN_CHAT;
  const groups = chatGroups(rows, now, timeZone);

  function onKeyDown(event: React.KeyboardEvent) {
    const links = [...list.current?.querySelectorAll<HTMLElement>("a[data-chat]") ?? []], at = links.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    links[Math.max(0, Math.min(next, links.length - 1))]!.focus();
  }

  const row = (item: ChatRow) => (
    <Row key={item.id} row={item} current={item.id === current} stop={item.id === tabStop} onFocus={() => setStop(item.id)}
      onDelete={item.id === MAIN_CHAT ? undefined : () => setDeleting(item)}
      onOpen={(write) => {
        if (item.id !== current) track("open", item);
        workspace.show({ id: item.id === MAIN_CHAT ? undefined : item.id, fresh: false }, write);
        onNavigate?.(write);
      }} />
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col pt-3 [&_svg]:stroke-[1.7]">
      <div className="px-3">
        {surface === "sheet"
          ? <SheetTitle className="flex h-10 items-center px-2 text-md font-semibold">{t("chatListTitle")}</SheetTitle>
          : <div className="flex h-10 items-center px-2 text-md font-semibold text-foreground">{t("chatListTitle")}</div>}
        <SidebarMenuButton className={cn("gap-2 px-2", surface === "sheet" && "h-11")} isActive={open.fresh}
          render={<Link href={chatHref({ fresh: true })} prefetch={false} aria-current={open.fresh ? "page" : undefined} onNavigate={(event) => {
            event.preventDefault();
            track("new");
            workspace.startNew();
            onNavigate?.(true);
          }} />}>
          <SquarePen />
          <span>{t("chatNew")}</span>
        </SidebarMenuButton>
      </div>
      <div ref={list} onKeyDown={onKeyDown} className="mt-0.5 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 [scrollbar-color:var(--input-hover)_transparent] [scrollbar-width:thin]">
        <ul className="flex flex-col gap-0.5">{row(main)}</ul>
        {groups.map(({ name, rows }) => (
          <section key={name} aria-labelledby={`${labels}-${name}`} className="mt-4">
            <h2 id={`${labels}-${name}`} className="flex h-8 items-center px-2 text-2sm font-medium text-muted-foreground">{t(GROUP[name])}</h2>
            <ul className="flex flex-col gap-0.5">{rows.map(row)}</ul>
          </section>
        ))}
        {failed ? (
          <div role="alert" className="mt-4 flex flex-col items-start gap-2 px-2 text-2sm text-muted-foreground">
            {t("chatListError")}
            <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>{t("retry")}</Button>
          </div>
        ) : !jobs ? (
          <div aria-busy="true" className="mt-4 flex flex-col gap-0.5">
            {["w-16", "w-36", "w-44", "w-28"].map((width, index) => (
              <div key={width} className={cn("flex items-center px-2", index ? "h-9" : "h-8")}><Skeleton className={cn("h-3.5", width)} /></div>
            ))}
          </div>
        ) : rows.length ? null : <p className="mt-4 px-2 text-2sm text-muted-foreground">{t("chatListEmpty")}</p>}
      </div>
      <DeleteChat chats={chats} row={deleting} onClose={() => setDeleting(null)} onDeleted={(row) => track("delete", row)}
        focusAfter={() => list.current?.querySelector<HTMLElement>("a[data-chat]") ?? null} />
    </div>
  );
}

function Row({ row, current, stop, onFocus, onOpen, onDelete }: {
  row: ChatRow; current: boolean; stop: boolean; onFocus: () => void; onOpen: (write: boolean) => void; onDelete?: () => void;
}) {
  const { t } = useLocale();
  const link = React.useRef<HTMLAnchorElement>(null);
  // Opened from elsewhere, such as a link or the Back button, the row can be further down.
  React.useEffect(() => { if (current) link.current?.scrollIntoView({ block: "nearest" }); }, [current]);
  // A click goes on in the message box. With the keyboard the focus stays in the list, and on a touch screen no keyboard opens.
  const clicked = React.useRef(false);
  const unread = row.mark === "unread";
  return (
    <li className="group/chat relative" onFocus={onFocus}>
      <Link ref={link} data-chat={row.id} href={chatHref({ id: onDelete && row.id, fresh: false })} prefetch={false} title={row.title}
        aria-current={current ? "page" : undefined} tabIndex={stop ? 0 : -1}
        onClick={(event) => { clicked.current = event.detail > 0 && window.matchMedia("(pointer: fine)").matches; }}
        onNavigate={(event) => { event.preventDefault(); onOpen(clicked.current); }}
        className={cn(
          "flex min-h-9 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring group-has-data-popup-open/chat:bg-accent max-md:min-h-11 pointer-coarse:min-h-11",
          (unread || current) && "font-medium text-foreground",
          current && "bg-sidebar-accent hover:bg-sidebar-accent group-has-data-popup-open/chat:bg-sidebar-accent",
          // The menu takes the place of the mark, and room from the title, only while it shows. A touch screen shows both.
          onDelete && "group-focus-within/chat:pr-10 group-hover/chat:pr-10 group-has-data-popup-open/chat:pr-10 pointer-coarse:pr-10",
        )}>
        <span className="min-w-0 flex-1 truncate">{row.title}</span>
        {row.mark ? <Mark mark={row.mark} className={onDelete && "pointer-fine:group-focus-within/chat:hidden pointer-fine:group-hover/chat:hidden pointer-fine:group-has-data-popup-open/chat:hidden"} /> : null}
      </Link>
      {onDelete ? (
        <div className="absolute inset-y-0 right-0.5 flex items-center opacity-0 group-focus-within/chat:opacity-100 group-hover/chat:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger aria-label={t("chatRowActions", { title: row.title })} tabIndex={stop ? 0 : -1}
              className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground hover:bg-transparent hover:text-foreground")}>
              <Ellipsis aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem variant="destructive" onClick={onDelete}><Trash2 />{t("delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </li>
  );
}

/** Asks first and says what else ends. The server cancels the member's own scheduled tasks with the conversation. */
function DeleteChat({ chats: { open, update, reload }, row, onClose, onDeleted, focusAfter }: {
  chats: ReturnType<typeof useChats>; row: ChatRow | null; onClose: () => void; onDeleted: (row: ChatRow) => void; focusAfter: () => HTMLElement | null;
}) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const workspace = useChatWorkspace();
  const [busy, setBusy] = React.useState(false);
  // The words stay while the dialog closes.
  const [shown, setShown] = React.useState(row);
  if (row && row !== shown) setShown(row);
  const tasks = shown?.job?.cancels ?? 0;
  const removed = React.useRef(false);

  async function remove() {
    if (!row || busy) return;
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
    if (open.id === row.id) window.history.replaceState(null, "", chatHref({ fresh: false }));
    workspace.forget(row.id);
    const others = (jobs: Job[]) => jobs.filter(({ id }) => id !== row.id);
    await update((list) => list && { mine: others(list.mine), team: others(list.team) });
    // A teammate's task goes on without the conversation about it.
    void reload();
  }

  return (
    <AlertDialog open={row !== null} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <AlertDialogContent finalFocus={() => removed.current ? focusAfter() ?? true : true}>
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

/**
 * Where the list has no column of its own: what is open, the list one tap away, and a new chat. `column` is whether the list
 * stands beside the chat once the window is wide enough. `menu` opens the main navigation on a phone.
 */
export function ChatBar({ column, menu }: { column: boolean; menu: React.ReactNode }) {
  const { t } = useLocale();
  const { startNew } = useChatWorkspace();
  const { open, title, rows } = useChats();
  const track = useChatEvents("header");
  const [listing, setListing] = React.useState(false);
  const write = React.useRef(false);
  const waiting = waitingMark([useMainMark(!open.id), ...rows.map(({ mark }) => mark)]);
  const icon = cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-foreground/80 [&_svg]:size-5 [&_svg]:stroke-[1.7]");
  return (
    <header className={cn("sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-4 md:px-8", column && "lg:hidden")}>
      <div className="flex items-center gap-2 md:hidden">{menu}<WakaMark className="size-6" /></div>
      <span className="min-w-0 flex-1 truncate text-md font-semibold" title={title}>{title}</span>
      <div className="-mr-2 flex shrink-0 items-center gap-1">
        <button type="button" className={cn(icon, "relative")} aria-haspopup="dialog" aria-expanded={listing}
          aria-label={waiting ? `${t("chatListTitle")}, ${t(MARK[waiting])}` : t("chatListTitle")} title={t("chatListTitle")} onClick={() => setListing(true)}>
          <MessagesSquare aria-hidden />
          {waiting ? <span aria-hidden className={cn("absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-background", waiting === "asks" ? "bg-warning-dot" : "bg-primary")} /> : null}
        </button>
        <Link href={chatHref({ fresh: true })} prefetch={false} aria-label={t("chatNew")} title={t("chatNew")} className={icon}
          onNavigate={(event) => { event.preventDefault(); track("new"); startNew(); }}>
          <SquarePen aria-hidden />
        </Link>
      </div>
      <Sheet open={listing} onOpenChange={setListing}>
        <SheetContent side="left" showCloseButton={false} className="w-72 gap-0 bg-sidebar p-0 text-sidebar-foreground data-[side=left]:w-72"
          finalFocus={() => write.current ? document.querySelector<HTMLElement>("[data-chat-pane]:not([hidden]) textarea[name=message]") ?? true : true}>
          <ChatList surface="sheet" onNavigate={(writes) => { write.current = writes; setListing(false); }} />
        </SheetContent>
      </Sheet>
    </header>
  );
}
