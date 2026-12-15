"use client";

import { usePathname } from "next/navigation";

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
      {pathname === "/chat" ? <ChatSkeleton /> : pathname.startsWith("/channels") ? <ChatAppsSkeleton /> : <ListPageSkeleton />}
    </div>
  );
}

/** Web chat before its history arrives: one assistant turn and the composer. */
export function ChatSkeleton() {
  return (
    <div aria-hidden className="mx-auto flex h-[calc(100svh-7.5rem)] w-full max-w-3xl flex-col md:h-[calc(100svh-6rem)]">
      <div className="flex flex-1 gap-3.5 pt-4 md:px-2">
        <Skeleton className="size-7 shrink-0 rounded-full" />
        <div className="flex-1 space-y-2.5 pt-1.5">
          <Skeleton className="h-3.5 w-3/5" />
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-2/5" />
        </div>
      </div>
      <div className="h-[54px] rounded-2xl border border-border bg-card" />
    </div>
  );
}

/** The Chat apps page: its title and one card per chat app. */
function ChatAppsSkeleton() {
  return (
    <div aria-hidden className="mx-auto w-full max-w-[896px] space-y-9">
      <Skeleton className="h-8 w-40" />
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {Array.from({ length: 3 }, (_, index) => <ChannelCardSkeleton key={index} />)}
      </div>
    </div>
  );
}

export function ChannelCardSkeleton() {
  return (
    <div className="flex min-h-[76px] items-center gap-3.5 px-4 py-3.5">
      <Skeleton className="size-10 shrink-0" />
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
