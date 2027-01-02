"use client";

import { usePathname } from "next/navigation";
import { cn } from "cn";

import { useAppearance } from "@/components/appearance";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale } from "@/lib/i18n";

/**
 * The organization context gates every workbench page. The loading state is shaped like the page being opened
 * (web chat, the chat-app cards, or a titled list), so the first paint does not jump into a different layout.
 */
export function WorkbenchLoading() {
  const { t } = useLocale();
  const pathname = usePathname() ?? "";

  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">{t("liveDataLoading")}</span>
      {pathname === "/chat" ? <ChatSkeleton /> : pathname === "/goals" ? <GoalListSkeleton /> : pathname.startsWith("/goals/") ? <GoalPaneSkeleton draft={pathname === "/goals/new"} /> : pathname.startsWith("/channels") ? <ChatAppsSkeleton /> : <ListPageSkeleton />}
    </div>
  );
}

/** The height of the chat page: the window without the bar that the shell puts over it (`--chat-bar`). */
export const CHAT_HEIGHT = "h-[calc(100svh-var(--chat-bar,0px))]";

/** The column of the conversation in the full width that scrolls: 720px, or as wide as the other pages when the member chose that. */
export function useChatColumn() {
  const wide = useAppearance().appearance.chatWidth === "wide";
  return cn("mx-auto w-full px-4 sm:px-8", wide ? "max-w-[1040px]" : "max-w-[784px]");
}

/** The conversation's history before it arrives, at its end like the history itself, and the message box. */
export function ChatSkeleton() {
  const column = useChatColumn();
  const reply = (lines: string[]) => (
    <div className="flex gap-3.5">
      <Skeleton className="size-7 shrink-0 rounded-full" />
      <div className="flex-1 space-y-2.5 pt-1.5">{lines.map((width) => <Skeleton key={width} className={cn("h-3.5", width)} />)}</div>
    </div>
  );
  return (
    <div aria-hidden className={cn("flex flex-col", CHAT_HEIGHT)}>
      <div className={cn(column, "flex min-h-0 flex-1 flex-col gap-7 overflow-hidden pt-8")}>
        {reply(["w-3/5", "w-4/5", "w-2/5"])}
        <Skeleton className="h-11 w-2/5 shrink-0 self-end rounded-2xl rounded-br-xs" />
        {reply(["w-4/5", "w-1/2"])}
      </div>
      <div className={cn(column, "pb-5")}><div className="h-[54px] rounded-2xl border border-input bg-card dark:bg-input/30" /></div>
    </div>
  );
}

/** The goals: a headline and the rows under it, as wide as the page itself. */
export function GoalListSkeleton() {
  return (
    <div aria-hidden className="@container/pane">
      <div className="mx-auto w-full max-w-[1040px] px-8 py-12 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-6">
        <div className="flex h-9 items-center"><Skeleton className="h-[26px] w-52 max-w-full" /></div>
        <div className="mt-8 divide-y divide-divider-subtle rounded-xl border border-border bg-card dark:divide-border">
          {["w-44", "w-32", "w-52", "w-40"].map((width) => (
            <div key={width} className="flex h-[70px] flex-col justify-center gap-2 px-5 @max-[640px]/pane:px-4">
              <Skeleton className={cn("h-3.5", width)} />
              <Skeleton className="h-3 w-2/5" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** One goal: its header, the conversation and the plan beside it. A new goal has only the question. */
export function GoalPaneSkeleton({ draft = false, inline = false }: { draft?: boolean; inline?: boolean }) {
  return (
    <div aria-hidden className="@container/pane flex min-h-[calc(100svh-var(--above,0px))] flex-col">
      {inline ? null : <div className="flex h-16 w-full items-center px-8 @max-[900px]/pane:h-14 @max-[900px]/pane:px-6 @max-[640px]/pane:px-4"><Skeleton className="h-4 w-56 max-w-full" /></div>}
      {draft ? (
        <div className="mx-auto w-full max-w-[752px] px-8 pt-20 @max-[900px]/pane:px-6 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-6">
          <div className="flex h-9 items-center"><Skeleton className="h-[26px] w-52 max-w-full" /></div>
          <div className="mt-5 h-[160px] rounded-2xl border border-border bg-card" />
        </div>
      ) : (
        <div className="flex min-h-0 w-full flex-1">
          <div className="min-w-0 flex-1">
            <div className="mx-auto flex w-full max-w-[752px] gap-3.5 px-8 pt-6 @max-[900px]/pane:px-6 @max-[640px]/pane:px-4">
              <Skeleton className="size-7 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2.5 pt-1.5">
                {["w-3/5", "w-4/5", "w-2/5"].map((width) => <Skeleton key={width} className={cn("h-3.5", width)} />)}
              </div>
            </div>
          </div>
          <div className="w-[328px] shrink-0 space-y-5 border-l border-divider-subtle px-6 pt-6 dark:border-border @max-[900px]/pane:hidden">
            {["w-32", "w-44", "w-40", "w-28"].map((width) => (
              <div key={width} className="grid grid-cols-[12px_minmax(0,1fr)] items-center gap-x-4">
                <Skeleton className="mx-auto size-2 rounded-full" />
                <Skeleton className={cn("h-3.5", width)} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The Chat apps page: its title and one card per chat app. */
function ChatAppsSkeleton() {
  return (
    <div aria-hidden className="w-full space-y-8">
      <Skeleton className="h-8 w-40" />
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {Array.from({ length: 3 }, (_, index) => <ChannelCardSkeleton key={index} />)}
      </div>
    </div>
  );
}

function ChannelCardSkeleton() {
  return (
    <div className="flex min-h-19 items-center gap-4 px-4 py-3">
      <Skeleton className="size-10 shrink-0 rounded-md" />
      <div className="flex-1 space-y-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-3 w-48 max-w-full" />
      </div>
      <Skeleton className="h-8 w-20" />
    </div>
  );
}

/** Every other workbench page: a title over a list panel. */
function ListPageSkeleton() {
  return (
    <div aria-hidden className="mx-auto w-full max-w-[976px] space-y-8">
      <Skeleton className="h-8 w-48" />
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex min-h-16 items-center gap-3 px-4 py-3">
            <Skeleton className="size-8 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <Skeleton className="h-3 w-14" />
          </div>
        ))}
      </div>
    </div>
  );
}
