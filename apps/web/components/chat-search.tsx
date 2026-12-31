"use client";

import * as React from "react";
import Link from "next/link";
import { Loader2, Search, XIcon } from "lucide-react";
import { cn } from "cn";

import { Mark, useChatEvents } from "@/components/chat-list";
import { useChats, useChatWorkspace } from "@/components/chat-workspace";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { shortMoment } from "@/lib/chat-times";
import { chatHref, fitsName, foundChats, splitMatch, type ChatRow, type FoundChat } from "@/lib/conversations";
import { useLocale } from "@/lib/i18n";
import type { JobMatch, JobSearch } from "@waka/protocol/api";

/** How long the member has stopped typing before the server is asked, which reads all of their messages. */
const TYPED_MS = 300;
/** The server refuses a longer text. */
const LONGEST = 200;
/** What the server calls the main chat. */
const MAIN = "chat";

type Page = { name: string; href: string };
type Entry = { key: string; name: string; href: string; found?: FoundChat };

/**
 * Finds a conversation by its title or by what was said in it, archived ones too, and a page by its name, with the keyboard
 * alone. Reads the address, so it needs a Suspense boundary.
 */
export function ChatSearch({ pages }: { pages: Page[] }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { searching, search, afterSheet } = useChatWorkspace();
  const track = useChatEvents("keyboard");
  const field = React.useRef<HTMLInputElement>(null);

  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    // On a Mac, Control and K delete the rest of the line.
    const held = /Mac|iP/.test(navigator.platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.key.toLowerCase() !== "k" || !held || event.shiftKey || event.altKey || event.defaultPrevented) return;
    event.preventDefault();
    if (searching) return search(false);
    // Another dialog waits for the member.
    if (document.querySelector("[role=dialog][data-open], [role=alertdialog][data-open]")) return;
    track("search");
    search(true);
  });
  React.useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  // On a computer there is room above for a note, such as the one with Undo.
  return (
    <Dialog open={searching} onOpenChange={search}>
      <DialogContent showCloseButton={false} initialFocus={field} finalFocus={afterSheet}
        className="top-4 max-h-[calc(100dvh-2rem)] translate-y-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:top-[12dvh] sm:max-h-[70dvh] sm:max-w-140">
        <DialogTitle className="sr-only">{t("chatSearch")}</DialogTitle>
        <Finder key={orgId} field={field} pages={pages} />
      </DialogContent>
    </Dialog>
  );
}

/** What the server found last, for which words. Its answer to words that have changed since does not count any more. */
function useMessages(words: string) {
  const { orgId } = useWorkbenchOrg();
  const [answer, setAnswer] = React.useState<{ words: string; items: JobMatch[] } | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!words) return;
    const stop = new AbortController();
    const read = async () => {
      const response = await fetch(`/api/orgs/${orgId}/jobs/search`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: words }), cache: "no-store", signal: stop.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json() as JobSearch).items;
    };
    const timer = window.setTimeout(async () => {
      const items = await read().catch(() => null);
      if (stop.signal.aborted) return;
      setFailed(items ? null : words);
      if (items) setAnswer({ words, items });
    }, TYPED_MS);
    return () => {
      stop.abort();
      window.clearTimeout(timer);
    };
  }, [orgId, words, attempt]);
  return {
    answer: words ? answer : null, failed: !!words && failed === words, busy: !!words && failed !== words && answer?.words !== words,
    retry: () => { setFailed(null); setAttempt((count) => count + 1); },
  };
}

function Finder({ field, pages }: { field: React.RefObject<HTMLInputElement | null>; pages: Page[] }) {
  const { t } = useLocale();
  const { search, follow, newChat, gone } = useChatWorkspace();
  const { groups: { pinned, recent, archived } } = useChats();
  const track = useChatEvents("search");
  const [text, setText] = React.useState("");
  const words = text.replace(/\s+/g, " ").trim();
  const { answer, failed, busy, retry } = useMessages(words);
  const [picked, setPicked] = React.useState<string | null>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const id = React.useId();

  const listed = (rows: ChatRow[]) => rows.map((row): Entry => ({ key: row.id, name: row.title, href: chatHref({ id: row.id, fresh: false }), found: { ...row, excerpt: null, row } }));
  const matches = words ? foundChats([...pinned, ...recent, ...archived], answer, words, gone) : [];
  const parts: { name: string; entries: Entry[] }[] = [
    ...(words ? [{ name: t("chatListTitle"), entries: matches.map((found): Entry => found.id === MAIN
      ? { key: MAIN, name: t("chatMain"), href: chatHref({ fresh: false }), found }
      : { key: found.id, name: found.title, href: chatHref({ id: found.id, fresh: false }), found }) }]
      : [{ name: t("chatPinned"), entries: listed(pinned) }, { name: t("chatRecent"), entries: listed(recent) }]),
    { name: t("chatSearchPages"), entries: [{ name: t("chatNew"), href: chatHref({ fresh: true }) }, ...pages].filter(({ name }) => fitsName(name, words)).map((page) => ({ ...page, key: page.href })) },
  ].filter(({ entries }) => entries.length);
  const entries = parts.flatMap((part) => part.entries);
  const at = Math.max(0, entries.findIndex(({ key }) => key === picked));

  function onKeyDown(event: React.KeyboardEvent) {
    // Enter and the arrows belong to the input method while it composes.
    if (event.nativeEvent.isComposing) return;
    const next = { ArrowDown: at + 1, ArrowUp: at - 1 }[event.key];
    if (event.key !== "Enter" && next === undefined) return;
    event.preventDefault();
    if (next === undefined) return list.current?.querySelector<HTMLElement>("[aria-selected=true]")?.click();
    const entry = entries.at(next % entries.length);
    if (!entry) return;
    setPicked(entry.key);
    list.current?.querySelectorAll("[role=option]")[entries.indexOf(entry)]?.scrollIntoView({ block: "nearest" });
  }

  function onNavigate(event: { preventDefault(): void }, { key, href, found }: Entry) {
    const write = { write: window.matchMedia("(pointer: fine)").matches, inSheet: true };
    if (found) {
      track("open", key === MAIN ? { main: null } : { row: found.row });
      follow(event, { id: key === MAIN ? undefined : key, fresh: false }, write);
    } else if (href === chatHref({ fresh: true })) {
      track("new");
      follow(event, newChat(), write);
    } else if (href === "/chat") follow(event, { fresh: false }, write);
    search(false);
  }

  const none = !busy && !failed && !entries.length;
  return (
    <>
      <div className="flex h-13 items-center gap-3 border-b border-border pr-2 pl-4">
        <Search aria-hidden className="size-4.5 shrink-0 text-muted-foreground" strokeWidth={1.7} />
        <Input ref={field} type="text" enterKeyHint="go" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={LONGEST} value={text}
          onChange={(event) => { setText(event.target.value); setPicked(null); }} onKeyDown={onKeyDown}
          role="combobox" aria-expanded={entries.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={entries.length ? `${id}-${at}` : undefined}
          aria-label={t("chatSearch")} placeholder={t("chatSearch")}
          className="h-full flex-1 rounded-none border-0 bg-transparent px-0 focus-visible:ring-0 dark:bg-transparent" />
        {busy ? <Loader2 aria-hidden className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" /> : null}
        <DialogClose render={<Button variant="ghost" size="icon" />} aria-label={t("close")}><XIcon aria-hidden /></DialogClose>
      </div>
      <div className="flex min-h-0 flex-col">
        <div ref={list} id={`${id}-list`} role="listbox" aria-label={t("chatSearch")} aria-busy={busy} className={cn("min-h-0 overflow-y-auto overscroll-contain scroll-py-2", entries.length > 0 && "p-2")}>
          {parts.map((part, index) => {
            const before = parts.slice(0, index).reduce((count, { entries: { length } }) => count + length, 0);
            return (
              <div key={part.name} role="group" aria-label={part.name}>
                <div aria-hidden className="flex h-8 items-center px-3 text-2sm font-medium text-muted-foreground">{part.name}</div>
                {part.entries.map((entry, place) => (
                  <Option key={entry.key} id={`${id}-${before + place}`} entry={entry} words={words} picked={before + place === at}
                    onPick={() => setPicked(entry.key)} onNavigate={(event) => onNavigate(event, entry)} />
                ))}
              </div>
            );
          })}
        </div>
        {none ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t("chatSearchNone")}</p> : null}
        {busy && !entries.length ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t("chatSearchBusy")}</p> : null}
        {failed ? (
          <div role="alert" className={cn("flex shrink-0 items-center justify-between gap-3 px-4 py-2 text-2sm text-muted-foreground", entries.length > 0 && "border-t border-border")}>
            {t("chatSearchError")}
            <Button type="button" variant="outline" size="sm" onClick={() => { retry(); field.current?.focus(); }}>{t("retry")}</Button>
          </div>
        ) : null}
      </div>
      <span role="status" className="sr-only">{none ? t("chatSearchNone") : answer && !busy ? t(matches.length === 1 ? "chatSearchOne" : "chatSearchCount", { count: matches.length }) : ""}</span>
    </>
  );
}

function Option({ id, entry: { name, href, found }, words, picked, onPick, onNavigate }: {
  id: string; entry: Entry; words: string; picked: boolean; onPick: () => void; onNavigate: (event: { preventDefault(): void }) => void;
}) {
  const { t, locale } = useLocale();
  const timeZone = useMemberTimeZone(), now = useNow();
  const { excerpt = null, row = null } = found ?? {};
  const [before, hit, after] = splitMatch(excerpt ?? "", words);
  return (
    <Link id={id} href={href} prefetch={false} role="option" aria-selected={picked} tabIndex={-1} onMouseMove={onPick} onNavigate={onNavigate}
      className={cn("flex cursor-default items-center gap-3 rounded-md px-3 text-sm text-foreground outline-none aria-selected:bg-accent",
        // What a conversation says about the match comes later than its name. Its row has the room for it from the start, so nothing moves.
        found && words ? "h-13" : "h-9 max-md:h-11")}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {excerpt ? <span className="block truncate text-2sm text-muted-foreground">{before}<mark className="bg-transparent font-medium text-foreground">{hit}</mark>{after}</span> : null}
      </span>
      {row?.archivedAt ? <span className="shrink-0 text-xs text-muted-foreground">{t("chatSearchArchived")}</span>
        : excerpt ? <time dateTime={found!.at} className="shrink-0 text-xs text-muted-foreground">{shortMoment(found!.at, now, timeZone, locale)}</time> : null}
      {row?.mark ? <Mark mark={row.mark} /> : null}
    </Link>
  );
}
