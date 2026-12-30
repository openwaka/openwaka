"use client";

import * as React from "react";
import Link from "next/link";
import { Ellipsis, Loader2, MessageCircle, MessagesSquare, Plus, SquarePen, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { useChats, useChatWorkspace, MAIN_CHAT } from "@/components/chat-workspace";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { WakaMark } from "@/components/waka-mark";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { sendJson } from "@/lib/api/real-client";
import { chatHref, waitingMark, type ChatMark, type ChatRow } from "@/lib/conversations";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { Job } from "@waka/protocol/api";

/** Where a conversation was opened from: the sidebar or its drawer, the sheet beside a narrow sidebar, or the bar over the chat. */
type Surface = "sidebar" | "sheet" | "header";

const MARK = { working: "chatMarkWorking", asks: "chatMarkAsks", unread: "chatMarkUnread" } as const satisfies Record<ChatMark, TranslationKey>;

/** Waka works there, waits for the member, or wrote something new. The spinner differs in shape, so the dots need no legend. */
function Mark({ mark, className }: { mark: ChatMark; className?: string }) {
  const { t } = useLocale();
  if (mark === "working") return <Loader2 role="img" aria-label={t(MARK.working)} className={cn("size-3.5! shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none", className)} />;
  return <span role="img" aria-label={t(MARK[mark])} className={cn("mx-0.5 size-2 shrink-0 rounded-full", mark === "asks" ? "bg-warning-dot" : "bg-primary", className)} />;
}

/** How the main chat stands: from this page while it is still there, else from the server. */
function useMainMark(open: boolean) {
  const { live, mainMark } = useChatWorkspace();
  return live.get(MAIN_CHAT)?.running ? "working" : open ? null : mainMark;
}

function useChatEvents(surface: Surface) {
  const { orgId } = useWorkbenchOrg();
  return (action: "new" | "open" | "delete", target?: "main" | "other", mark: ChatMark | null = null) =>
    trackProductEvent("waka_chat_list_used", { org_id: orgId, action, surface, ...(target && { target, indicator: mark ?? "none" }) });
}

type NavItemProps = { icon: React.ReactNode; name: string; row: string; surface?: Surface; onNavigate?: () => void };

/** The main chat in the navigation, with a new conversation one click away. */
export function ChatNavItem(props: NavItemProps) {
  return <React.Suspense fallback={<ChatNavRow {...props} open={false} mark={null} />}><OpenChatNavItem {...props} /></React.Suspense>;
}

function OpenChatNavItem(props: NavItemProps) {
  const { open } = useChats();
  return <ChatNavRow {...props} here={!!open} open={!!open && !open.id} fresh={!!open?.fresh} mark={useMainMark(!!open && !open.id)} />;
}

function ChatNavRow({ icon, name, row, surface = "sidebar", onNavigate, here = false, open, fresh = false, mark }: NavItemProps & {
  /** The chat page is open, and on it the main chat (`open`) or a conversation without a message (`fresh`). */
  here?: boolean; open: boolean; fresh?: boolean; mark: ChatMark | null;
}) {
  const { t } = useLocale();
  const { isMobile, setOpenMobile } = useSidebar();
  const { follow, newChat } = useChatWorkspace();
  const track = useChatEvents(surface);
  const warm = useWarmLink("/chat");
  const close = () => { setOpenMobile(false); onNavigate?.(); };
  const inSheet = isMobile || surface === "sheet";
  return (
    <SidebarMenuItem>
      <SidebarMenuButton className={cn(row, "pr-10")} isActive={open} aria-current={open ? "page" : undefined}
        render={<Link href="/chat" {...warm} onNavigate={(event) => {
          if (here && !open) track("open", "main", mark);
          follow(event, { fresh: false }, { inSheet });
          close();
        }} />}>
        {icon}
        <span>{name}</span>
        {mark ? <Mark mark={mark} className="ml-auto" /> : null}
      </SidebarMenuButton>
      <Link href={chatHref({ fresh: true })} prefetch={false} aria-label={t("chatNew")} title={t("chatNew")} aria-current={fresh ? "page" : undefined}
        onNavigate={(event) => {
          track("new");
          follow(event, newChat(), { write: true, inSheet });
          close();
        }}
        className={cn(
          "absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:size-9",
          fresh && "bg-sidebar-accent text-foreground",
          !here && "pointer-fine:md:opacity-0 pointer-fine:md:group-hover/menu-item:opacity-100",
        )}>
        <Plus aria-hidden className="size-[18px]" strokeWidth={1.7} />
      </Link>
    </SidebarMenuItem>
  );
}

/** A list fades out where it goes on. At its end the fade covers only the room below the last row. */
export const LIST_END = "[mask-image:linear-gradient(to_bottom,black_calc(100%-1.25rem),transparent)] [scrollbar-color:var(--input-hover)_transparent] [scrollbar-width:thin]";

/** The member's other conversations, the latest first. Reads the address, so it must sit inside a Suspense boundary. */
export function RecentChats({ surface, className, onNavigate }: { surface: "sidebar" | "sheet"; className?: string; onNavigate?: () => void }) {
  const { t } = useLocale();
  const { isMobile, setOpenMobile } = useSidebar();
  const workspace = useChatWorkspace();
  const chats = useChats();
  const { open, rows, jobs, failed, reload } = chats;
  const track = useChatEvents(surface);
  const [deleting, setDeleting] = React.useState<ChatRow | null>(null);
  const list = React.useRef<HTMLUListElement>(null);
  const label = React.useId();
  // The rows are one stop for Tab, and the arrow keys move between them. The row that had the focus last keeps the stop.
  const [stop, setStop] = React.useState<string | null>(null);
  const tabStop = [stop, open?.id].find((id) => rows.some((row) => row.id === id)) ?? rows[0]?.id;

  function onKeyDown(event: React.KeyboardEvent) {
    const links = [...list.current?.querySelectorAll<HTMLElement>("a[data-chat]") ?? []], at = links.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    links[Math.max(0, Math.min(next, links.length - 1))]!.focus();
  }

  return (
    <section aria-labelledby={label} className={cn("flex min-h-0 flex-col", className)}>
      <h2 id={label} className="flex h-8 shrink-0 items-center px-2 text-2sm font-medium text-muted-foreground">{t("chatRecent")}</h2>
      {failed ? (
        <div role="alert" className="flex flex-col items-start gap-2 px-2 pt-1 pb-5 text-2sm text-muted-foreground">
          {t("chatListError")}
          <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>{t("retry")}</Button>
        </div>
      ) : !jobs && !rows.length ? (
        <div aria-busy="true" className="flex flex-col gap-0.5 pb-5">
          {["w-36", "w-44", "w-28"].map((width) => <div key={width} className="flex h-9 items-center px-2"><Skeleton className={cn("h-3.5", width)} /></div>)}
        </div>
      ) : rows.length ? (
        <ul ref={list} onKeyDown={onKeyDown} className={cn("-mx-3 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-3 pb-5", LIST_END)}>
          {rows.map((row) => (
            <Row key={row.id} row={row} current={row.id === open?.id} stop={row.id === tabStop} onFocus={() => setStop(row.id)}
              onDelete={() => setDeleting(row)}
              onOpen={(event, write) => {
                if (row.id !== open?.id) track("open", "other", row.mark);
                workspace.follow(event, { id: row.id, fresh: false }, { write, inSheet: isMobile || surface === "sheet" });
                setOpenMobile(false);
                onNavigate?.();
              }} />
          ))}
        </ul>
      ) : <p className="px-2 pt-1 pb-5 text-2sm text-muted-foreground">{t("chatListEmpty")}</p>}
      <DeleteChat chats={chats} row={deleting} onClose={() => setDeleting(null)} onDeleted={(row) => track("delete", "other", row.mark)}
        focusAfter={() => list.current?.querySelector<HTMLElement>("a[data-chat]") ?? null} />
    </section>
  );
}

/** Whether the mouse made this click, not a key. Firefox counts Enter on a link as one click in `detail`, which only a browser without `pointerType` needs. */
const byMouse = (event: MouseEvent) => "pointerType" in event ? event.pointerType === "mouse" : event.detail > 0;

function Row({ row, current, stop, onFocus, onOpen, onDelete }: {
  row: ChatRow; current: boolean; stop: boolean; onFocus: () => void; onOpen: (event: { preventDefault(): void }, write: boolean) => void; onDelete: () => void;
}) {
  const { t } = useLocale();
  const link = React.useRef<HTMLAnchorElement>(null);
  // Opened from elsewhere, such as a link or the Back button, the row can be further down. The setup card below may take room later.
  React.useEffect(() => {
    const row = link.current, room = row?.closest("[data-sidebar=content]");
    if (!current || !row) return;
    const show = () => row.scrollIntoView({ block: "nearest" });
    show();
    if (!room) return;
    const resized = new ResizeObserver(show);
    resized.observe(room);
    return () => resized.disconnect();
  }, [current]);
  // A click goes on in the message box. With the keyboard the focus stays in the list, and on a touch screen no keyboard opens.
  const clicked = React.useRef(false);
  return (
    <li className="group/chat relative" onFocus={onFocus}>
      <Link ref={link} data-chat={row.id} href={chatHref({ id: row.id, fresh: false })} prefetch={false} title={row.title}
        aria-current={current ? "page" : undefined} tabIndex={stop ? 0 : -1}
        onClick={(event) => { clicked.current = byMouse(event.nativeEvent) && window.matchMedia("(pointer: fine)").matches; }}
        onNavigate={(event) => onOpen(event, clicked.current)}
        className={cn(
          "flex min-h-9 scroll-mb-5 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring group-has-data-popup-open/chat:bg-accent max-md:min-h-11",
          (row.mark === "unread" || current) && "font-medium text-foreground",
          current && "bg-sidebar-accent hover:bg-sidebar-accent group-has-data-popup-open/chat:bg-sidebar-accent",
          // The menu takes the place of the mark, and room from the title, only while it shows. A touch screen shows both.
          "group-focus-within/chat:pr-10 group-hover/chat:pr-10 group-has-data-popup-open/chat:pr-10 pointer-coarse:pr-10",
        )}>
        <span className="min-w-0 flex-1 truncate">{row.title}</span>
        {row.mark ? <Mark mark={row.mark} className="pointer-fine:group-focus-within/chat:hidden pointer-fine:group-hover/chat:hidden pointer-fine:group-has-data-popup-open/chat:hidden" /> : null}
      </Link>
      <div className="absolute inset-y-0 right-1 flex items-center opacity-0 group-focus-within/chat:opacity-100 group-hover/chat:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger aria-label={t("chatRowActions", { title: row.title })} tabIndex={stop ? 0 : -1}
            className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-popup-open:text-foreground max-md:size-9">
            <Ellipsis aria-hidden className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem variant="destructive" onClick={onDelete}><Trash2 />{t("delete")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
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
    if (open?.id === row.id) window.history.replaceState(null, "", chatHref({ fresh: false }));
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
 * Over the chat where the sidebar does not show the conversations: what is open and a new chat. `menu` opens the drawer on a
 * phone, which has the conversations too. Beside a narrow sidebar they get a button and a sheet of their own.
 */
export function ChatBar({ menu }: { menu: React.ReactNode }) {
  const { t } = useLocale();
  const { follow, newChat, afterSheet } = useChatWorkspace();
  const { open, title, rows } = useChats();
  const track = useChatEvents("header");
  const [listing, setListing] = React.useState(false);
  const waiting = waitingMark([useMainMark(!open?.id), ...rows.map(({ mark }) => mark)]);
  const icon = cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-foreground/80 [&_svg]:size-5 [&_svg]:stroke-[1.7]");
  const close = () => setListing(false);
  const dot = <span role="img" aria-label={waiting ? t(MARK[waiting]) : undefined} className={cn("pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full ring-2 ring-background", waiting === "asks" ? "bg-warning-dot" : "bg-primary")} />;
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-4">
      {menu ? <><span className="relative flex">{menu}{waiting ? dot : null}</span><WakaMark className="size-6" /></> : (
        <button type="button" className={cn(icon, "relative -ml-2")} aria-haspopup="dialog" aria-expanded={listing}
          aria-label={t("chatListTitle")} title={t("chatListTitle")} onClick={() => setListing(true)}>
          <MessagesSquare aria-hidden />
          {waiting ? dot : null}
        </button>
      )}
      <span className="min-w-0 flex-1 truncate text-md font-semibold" title={title}>{title}</span>
      <Link href={chatHref({ fresh: true })} prefetch={false} aria-label={t("chatNew")} title={t("chatNew")} className={cn(icon, "-mr-2")}
        onNavigate={(event) => { track("new"); follow(event, newChat(), { write: true }); }}>
        <SquarePen aria-hidden />
      </Link>
      <Sheet open={listing} onOpenChange={setListing}>
        <SheetContent side="left" showCloseButton={false} finalFocus={afterSheet} className="w-72 gap-0 bg-sidebar px-3 pt-3 pb-0 text-sidebar-foreground data-[side=left]:w-72">
          <SheetTitle className="flex h-10 shrink-0 items-center px-2 text-md font-semibold">{t("chatListTitle")}</SheetTitle>
          <SidebarMenu><ChatNavItem icon={<MessageCircle />} name={t("chatMain")} row="h-9 px-2" surface="sheet" onNavigate={close} /></SidebarMenu>
          <RecentChats surface="sheet" className="mt-4 flex-1" onNavigate={close} />
        </SheetContent>
      </Sheet>
    </header>
  );
}
