"use client";

import * as React from "react";
import Link from "next/link";
import { Archive, ChevronRight, Loader2, MessageCircle, MessagesSquare, Plus, Search, SquarePen } from "lucide-react";
import { cn } from "cn";

import { UNDO_MS, useChatActions } from "@/components/chat-actions";
import { useChats, useChatWorkspace, MAIN_CHAT, type PutAway } from "@/components/chat-workspace";
import { RailButton } from "@/components/sidebar-rail";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useShortcut } from "@/hooks/use-shortcut";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { chatHref, inOrder, waitingMark, type ChatGroups, type ChatMark, type ChatRow } from "@/lib/conversations";
import { useLocale, type TranslationKey } from "@/lib/i18n";

/** Where the member did it: the sidebar or its drawer, the sheet that the narrow sidebar or the bar opens, the bar over the chat, the search or a key. */
type Surface = "sidebar" | "sheet" | "header" | "search" | "keyboard";

const MARK = { working: "chatMarkWorking", asks: "chatMarkAsks", failed: "chatMarkFailed", unread: "chatMarkUnread" } as const satisfies Record<ChatMark, TranslationKey>;

const DOT = { asks: "bg-warning-dot", failed: "bg-destructive", unread: "bg-primary" } as const;

/** Waka works there, waits for the member, could not finish, or wrote something new. The spinner differs in shape, so the dots need no legend. */
export function Mark({ mark, className }: { mark: ChatMark; className?: string }) {
  const { t } = useLocale();
  if (mark === "working") return <Loader2 role="img" aria-label={t(MARK.working)} className={cn("size-3.5! shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none", className)} />;
  return <span role="img" aria-label={t(MARK[mark])} className={cn("mx-0.5 size-2 shrink-0 rounded-full", DOT[mark], className)} />;
}

/** How the main chat stands: from this page while it is still there, else from the server. */
function useMainMark(open: boolean) {
  const { live, mainMark } = useChatWorkspace();
  return live.get(MAIN_CHAT)?.running ? "working" : open ? null : mainMark;
}

/**
 * The dot on what opens the list: something in it waits for the member. `besides` is a conversation that does not count, such
 * as the one in front of them.
 */
function useWaiting(besides?: string) {
  const { open, groups: { pinned, recent } } = useChats();
  return waitingMark([useMainMark(!!open && !open.id), ...[...pinned, ...recent].filter(({ id }) => id !== besides).map(({ mark }) => mark)]);
}

/** One that left the list was archived in its own conversation or on another device, or it is gone. Not `on` where the open list looks after it. */
function useArchiveNews(on = true) {
  const { gone } = useChatWorkspace();
  const { jobs, reloadArchive } = useChats();
  const known = React.useRef<string[]>([]);
  React.useEffect(() => {
    const ids = jobs.map(({ id }) => id);
    if (on && known.current.some((id) => !ids.includes(id) && !gone.has(id))) void reloadArchive();
    known.current = ids;
  }, [on, jobs, gone, reloadArchive]);
}

const groupOf = ({ archivedAt, pinnedAt }: ChatRow): keyof ChatGroups => archivedAt ? "archived" : pinnedAt ? "pinned" : "recent";

/** `opened` is the row of a conversation, or its mark for the main chat. Renaming, pinning and archiving are counted by the server. */
export function useChatEvents(surface: Surface) {
  const { orgId } = useWorkbenchOrg();
  return (action: "new" | "open" | "delete" | "search", opened?: { row: ChatRow | null } | { main: ChatMark | null }) => {
    const row = opened && "row" in opened ? opened.row : null, mark = opened && "main" in opened ? opened.main : row?.mark;
    trackProductEvent("waka_chat_list_used", {
      org_id: orgId, action, surface, ...(opened && { target: "main" in opened ? "main" : "other", indicator: mark ?? "none" }), ...(row && { group: groupOf(row) }),
    });
  };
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
          if (here && !open) track("open", { main: mark });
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
          "absolute top-1/2 right-1 flex size-7 -translate-y-1/2 cursor-default items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:size-9",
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

const LABEL = "text-2sm font-medium text-muted-foreground";

/**
 * The member's other conversations: the pinned ones, the others from the latest on, and closed at the end those they archived.
 * Reads the address, so it must sit inside a Suspense boundary.
 */
export function RecentChats({ surface, archive, className, onNavigate }: {
  surface: "sidebar" | "sheet";
  /** Begins with the archived ones, open and in view. It gets their heading, for the focus. */
  archive?: React.RefObject<HTMLButtonElement | null>;
  className?: string; onNavigate?: () => void;
}) {
  const { t } = useLocale();
  const { isMobile, setOpenMobile } = useSidebar();
  const workspace = useChatWorkspace();
  const { open, groups: { pinned, recent, archived }, loaded, failed, reload, reloadArchive } = useChats();
  useArchiveNews();
  const track = useChatEvents(surface);
  const shortcut = useShortcut("K");
  const list = React.useRef<HTMLDivElement>(null);
  const actions = useChatActions({
    onDeleted: (row) => track("delete", { row }),
    focus: (id) => {
      const find = (what: string) => list.current?.querySelector<HTMLElement>(what);
      return find(`[data-undo="${id}"]`) ?? find(`a[data-chat="${id}"]`) ?? find('a[data-chat][tabindex="0"]') ?? find("h2 button");
    },
  });
  // Closed, unless the conversation that is open is in there.
  const [aside, setAside] = React.useState<boolean | null>(archive ? true : null);
  // One that was just archived still counts as open until the page has moved on. It stays where its Undo stands.
  const here = open?.id && !workspace.away.has(open.id) ? open.id : undefined;
  const showArchived = aside ?? archived.some(({ id }) => id === here);
  const inSheet = isMobile || surface === "sheet";
  const leave = () => { setOpenMobile(false); onNavigate?.(); };

  // The rows are one stop for Tab, and the arrow keys move between them. The row that had the focus last keeps the stop.
  const [stop, setStop] = React.useState<string | null>(null);
  const shown = [...pinned, ...recent, ...showArchived ? archived : []];
  const tabStop = [stop, open?.id].find((id) => shown.some((row) => row.id === id)) ?? shown[0]?.id;

  // The way back from the archive goes with the list, such as when its drawer closes. A note offers it then.
  const handOver = React.useEffectEvent(() => {
    for (const [id, { tell }] of workspace.away) {
      workspace.putAway(id, null);
      tell();
    }
  });
  React.useEffect(() => () => handOver(), []);

  // Again once the others are there, which push the archived ones down. In braces: newer browsers return a promise, which is no clean-up.
  React.useEffect(() => { archive?.current?.scrollIntoView({ block: "start" }); }, [archive, loaded]);

  function onKeyDown(event: React.KeyboardEvent) {
    const links = [...list.current?.querySelectorAll<HTMLElement>("a[data-chat]") ?? []], at = links.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    links[Math.max(0, Math.min(next, links.length - 1))]!.focus();
  }

  const rows = (chats: ChatRow[]) => chats.map((row) => {
    const away = row.archivedAt ? undefined : workspace.away.get(row.id);
    return away ? <Archived key={row.id} {...away} onPassed={() => {
      workspace.putAway(row.id, null);
      if (document.activeElement?.matches(`[data-undo="${row.id}"]`)) window.setTimeout(() => list.current?.querySelector<HTMLElement>('a[data-chat][tabindex="0"]')?.focus());
    }} /> : (
      <Row key={row.id} row={row} current={row.id === here} stop={row.id === tabStop} onFocus={() => setStop(row.id)} actions={actions}
        onOpen={(event, write) => {
          if (row.id !== open?.id) track("open", { row });
          workspace.follow(event, { id: row.id, fresh: false }, { write, inSheet });
          leave();
        }} />
    );
  });
  /** With what was just archived where it stood. */
  const away = [...workspace.away.values()].map(({ row }) => row);
  const withAway = (chats: ChatRow[], group: "pinned" | "recent") => {
    const gone = away.filter((row) => groupOf(row) === group && !chats.some(({ id }) => id === row.id));
    return gone.length ? inOrder([...chats, ...gone]) : chats;
  };
  const pinnedRows = withAway(pinned, "pinned"), recentRows = withAway(recent, "recent");

  return (
    <div className={cn("relative flex min-h-0 flex-col", className)}>
      <button type="button" aria-label={t("chatSearch")} title={`${t("chatSearch")} (${shortcut})`} aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K"
        onClick={() => {
          track("search");
          workspace.search(true);
          leave();
        }}
        className="absolute top-0.5 right-1 z-2 flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:-top-0.5 max-md:size-9">
        <Search aria-hidden className="size-4" strokeWidth={1.7} />
      </button>
      <div ref={list} data-chat-list onKeyDown={onKeyDown} className={cn("-mx-3 flex min-h-0 flex-col gap-3 overflow-y-auto px-3 pb-5", LIST_END)}>
        {pinnedRows.length ? <Group name={t("chatPinned")}>{rows(pinnedRows)}</Group> : null}
        {failed ? (
          <Group name={t("chatRecent")} note>
            <div role="alert" className="flex flex-col items-start gap-2 px-2 pt-1 text-2sm text-muted-foreground">
              {t("chatListError")}
              <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>{t("retry")}</Button>
            </div>
          </Group>
        ) : !loaded && !shown.length ? (
          <Group name={t("chatRecent")} note>
            <div aria-busy="true" className="flex flex-col gap-0.5">
              {["w-36", "w-44", "w-28"].map((width) => <div key={width} className="flex h-9 items-center px-2"><Skeleton className={cn("h-3.5", width)} /></div>)}
            </div>
          </Group>
        ) : recentRows.length ? <Group name={t("chatRecent")}>{rows(recentRows)}</Group>
          : pinnedRows.length ? null : <Group name={t("chatRecent")} note><p className="px-2 pt-1 text-2sm text-muted-foreground">{t("chatListEmpty")}</p></Group>}
        {archived.length ? (
          <section>
            <h2>
              <button ref={archive} type="button" aria-expanded={showArchived} onClick={() => {
                setAside(!showArchived);
                if (!showArchived) void reloadArchive();
              }}
                className={cn("flex h-8 w-full items-center gap-1 rounded-md px-2 outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:h-11", LABEL)}>
                {t("chatArchived")}
                <ChevronRight aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", showArchived && "rotate-90")} />
              </button>
            </h2>
            {showArchived ? <ul aria-label={t("chatArchived")} className="flex flex-col gap-0.5">{rows(archived)}</ul> : null}
          </section>
        ) : null}
      </div>
      {actions.dialogs}
    </div>
  );
}

/** A part of the list under its name, which stays in view while the part scrolls. A `note` stands there in place of rows. */
function Group({ name, note = false, children }: { name: string; note?: boolean; children: React.ReactNode }) {
  const label = React.useId();
  return (
    <section>
      <h2 id={label} className={cn("sticky top-0 z-1 flex h-8 items-center bg-sidebar px-2", LABEL,
        // Rows fade out under the name while they scroll below it, in browsers that can tell.
        "[container-type:scroll-state] after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-5 after:bg-linear-to-b after:from-sidebar after:to-transparent after:opacity-0 [@container_scroll-state(stuck:top)]:after:opacity-100")}>{name}</h2>
      {note ? children : <ul aria-labelledby={label} className="flex flex-col gap-0.5">{children}</ul>}
    </section>
  );
}

/** Whether the mouse made this click, not a key. Firefox counts Enter on a link as one click in `detail`, which only a browser without `pointerType` needs. */
const byMouse = (event: MouseEvent) => "pointerType" in event ? event.pointerType === "mouse" : event.detail > 0;

/** Where a conversation stood that was just archived. It stays while the pointer or the keyboard is on it. */
function Archived({ row, undo, onPassed }: PutAway & { onPassed: () => void }) {
  const { t } = useLocale();
  const item = React.useRef<HTMLLIElement>(null), note = React.useId();
  const passed = React.useEffectEvent(onPassed);
  React.useEffect(() => {
    let timer = 0;
    const wait = (ms: number) => { timer = window.setTimeout(() => item.current?.matches(":hover, :has(:focus-visible)") ? wait(1_000) : passed(), ms); };
    wait(UNDO_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <li ref={item} className="flex min-h-9 items-center gap-2 rounded-md pr-1 pl-2 text-sm text-muted-foreground max-md:min-h-11">
      <Archive aria-hidden className="size-3.5 shrink-0" strokeWidth={1.7} />
      <span className="min-w-0 flex-1 truncate" title={row.title}><span aria-hidden>{t("chatArchived")}</span><span id={note} className="sr-only">{t("chatArchivedNote", { title: row.title })}</span></span>
      <button type="button" data-undo={row.id} aria-describedby={note} onClick={undo}
        className="h-7 shrink-0 rounded-sm px-2 text-2sm font-medium text-foreground outline-none hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:h-11">
        {t("skillsUndo")}
      </button>
    </li>
  );
}

function Row({ row, current, stop, onFocus, onOpen, actions }: {
  row: ChatRow; current: boolean; stop: boolean; onFocus: () => void; onOpen: (event: { preventDefault(): void }, write: boolean) => void; actions: Pick<ReturnType<typeof useChatActions>, "menu" | "context">;
}) {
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
    // A message moves it to the top, and a pin above the others.
  }, [current, row.at, row.pinnedAt]);
  // A click goes on in the message box. With the keyboard the focus stays in the list, and on a touch screen no keyboard opens.
  const clicked = React.useRef(false);
  return (
    <li className="group/chat relative" onFocus={onFocus}>
      {actions.context(row, <Link ref={link} data-chat={row.id} href={chatHref({ id: row.id, fresh: false })} prefetch={false} title={row.title}
        aria-current={current ? "page" : undefined} tabIndex={stop ? 0 : -1}
        onClick={(event) => { clicked.current = byMouse(event.nativeEvent) && window.matchMedia("(pointer: fine)").matches; }}
        onNavigate={(event) => onOpen(event, clicked.current)}
        className={cn(
          "flex min-h-9 cursor-default scroll-mt-8 scroll-mb-5 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground outline-none select-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11",
          (row.mark === "unread" || current) && "font-medium text-foreground",
          // One ground for the whole row, also while the pointer is on its menu.
          current ? "bg-sidebar-accent" : "group-hover/chat:bg-accent group-has-data-popup-open/chat:bg-accent",
          // The menu takes the place of the mark, and room from the title, only while it shows. A touch screen shows both.
          "group-hover/chat:pr-10 group-has-focus-visible/chat:pr-10 group-has-data-popup-open/chat:pr-10 pointer-coarse:pr-10",
        )}>
        <span className="min-w-0 flex-1 truncate">{row.title}</span>
        {row.mark ? <Mark mark={row.mark} className="pointer-fine:group-hover/chat:hidden pointer-fine:group-has-focus-visible/chat:hidden pointer-fine:group-has-data-popup-open/chat:hidden" /> : null}
      </Link>)}
      <div className="absolute inset-y-0 right-1 flex items-center opacity-0 group-hover/chat:opacity-100 group-has-focus-visible/chat:opacity-100 group-has-data-popup-open/chat:opacity-100 pointer-coarse:opacity-100">
        {actions.menu(row, {
          tabIndex: stop ? 0 : -1,
          className: "flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring data-popup-open:text-foreground max-md:size-9",
        })}
      </div>
    </li>
  );
}

/** The list over the page, where nothing beside it has room for the titles. `opener` finds what gets the focus back, if not what had it before. */
function ChatsSheet({ open, onOpenChange, archive = false, opener }: { open: boolean; onOpenChange: (open: boolean) => void; archive?: boolean; opener?: () => HTMLElement | null }) {
  const { t } = useLocale();
  const { afterSheet } = useChatWorkspace();
  const heading = React.useRef<HTMLButtonElement>(null);
  const close = () => onOpenChange(false);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" showCloseButton={false} initialFocus={archive ? heading : undefined}
        finalFocus={() => { const next = afterSheet(); return next === true && opener?.() || next; }}
        className="w-72 gap-0 bg-sidebar px-3 pt-3 pb-0 text-sidebar-foreground data-[side=left]:w-72">
        <SheetTitle className="flex h-10 shrink-0 items-center px-2 text-md font-semibold">{t("chatListTitle")}</SheetTitle>
        <SidebarMenu><ChatNavItem icon={<MessageCircle />} name={t("chatMain")} row="h-9 px-2" surface="sheet" onNavigate={close} /></SidebarMenu>
        <RecentChats key={String(archive)} surface="sheet" archive={archive ? heading : undefined} className="mt-4 flex-1" onNavigate={close} />
      </SheetContent>
    </Sheet>
  );
}

/**
 * The conversations in the narrow sidebar: two items that open the list, one of them at the archived ones. Reads the address,
 * so it must sit inside a Suspense boundary.
 */
export function RailChats() {
  const { t } = useLocale();
  const { open, groups: { archived } } = useChats();
  const waiting = useWaiting(open?.id);
  const [list, setList] = React.useState({ open: false, archive: false });
  useArchiveNews(!list.open);
  const recentItem = React.useRef<HTMLButtonElement>(null), archiveItem = React.useRef<HTMLButtonElement>(null);
  const opens = (archive: boolean) => ({ "aria-haspopup": "dialog", "aria-expanded": list.open && list.archive === archive, onClick: () => setList({ open: true, archive }) }) as const;
  return (
    <>
      <SidebarMenu className="gap-0.5">
        <SidebarMenuItem>
          <RailButton ref={recentItem} icon={MessagesSquare} name={t("chatRecent")} {...opens(false)}>
            {waiting ? <Mark mark={waiting} className="absolute top-1 left-[calc(50%+6px)] mx-0 ring-2 ring-sidebar" /> : null}
          </RailButton>
        </SidebarMenuItem>
        {archived.length ? <SidebarMenuItem><RailButton ref={archiveItem} icon={Archive} name={t("chatArchived")} {...opens(true)} /></SidebarMenuItem> : null}
      </SidebarMenu>
      {/* The last archived one can leave the archive in the list, and its item with it. */}
      <ChatsSheet open={list.open} archive={list.archive} onOpenChange={(open) => setList((now) => ({ ...now, open }))} opener={() => list.archive && archiveItem.current || recentItem.current} />
    </>
  );
}

/**
 * Over the chat: what is open, what to do with it, and a new chat. The conversation fades out below it. `menu` opens the drawer on a phone.
 * While the sidebar is closed, nothing else leads to the conversations (`listed`), so they get a button here.
 */
export function ChatBar({ menu, listed }: { menu: React.ReactNode; listed: boolean }) {
  const { t } = useLocale();
  const { follow, newChat } = useChatWorkspace();
  const { open, title, row } = useChats();
  const track = useChatEvents("header");
  const [listing, setListing] = React.useState(false);
  const bar = React.useRef<HTMLElement>(null);
  const actions = useChatActions({
    onDeleted: (gone) => track("delete", { row: gone }),
    focus: (id) => document.querySelector<HTMLElement>(`[data-undo="${id}"]`) ?? bar.current?.querySelector<HTMLElement>("[data-slot=dropdown-menu-trigger]")
      ?? document.querySelector<HTMLElement>(`[data-chat-list] a[data-chat="${id}"]`) ?? bar.current?.querySelector<HTMLElement>("a"),
  });
  // On a phone a question in the open conversation counts too.
  const waiting = useWaiting(menu ? undefined : open?.id);
  const icon = cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-foreground/80 max-md:size-11 md:size-8 [&_svg]:size-[18px]! [&_svg]:stroke-[1.7] max-md:[&_svg]:size-5!");
  const dot = <span role="img" aria-label={waiting ? t(MARK[waiting]) : undefined} className={cn("pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full ring-2 ring-background", waiting && DOT[waiting])} />;
  return (
    <header ref={bar} className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-1 bg-background px-4 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-5 after:bg-linear-to-b after:from-background after:to-transparent">
      {menu ? <span className="relative mr-1 flex">{menu}{waiting ? dot : null}</span> : listed ? null : (
        <button type="button" className={cn(icon, "relative mr-1 -ml-2")} aria-haspopup="dialog" aria-expanded={listing}
          aria-label={t("chatListTitle")} title={t("chatListTitle")} onClick={() => setListing(true)}>
          <MessagesSquare aria-hidden />
          {waiting ? dot : null}
        </button>
      )}
      <span className="min-w-0 flex-1 truncate text-sm font-medium max-md:text-md max-md:font-semibold" title={title}>{title}</span>
      {row ? actions.menu(row, { className: icon }) : null}
      <Link href={chatHref({ fresh: true })} prefetch={false} aria-label={t("chatNew")} title={t("chatNew")} className={cn(icon, "-mr-2")}
        onNavigate={(event) => { track("new"); follow(event, newChat(), { write: true }); }}>
        <SquarePen aria-hidden />
      </Link>
      {actions.dialogs}
      <ChatsSheet open={listing} onOpenChange={setListing} />
    </header>
  );
}
