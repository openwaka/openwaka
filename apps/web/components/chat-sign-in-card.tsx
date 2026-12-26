"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock, MinusCircle } from "lucide-react";

import { ServiceIcon } from "@/components/connector-shared";
import { buttonVariants } from "@/components/ui/button";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ChatSignInEnding, ChatSignInSettled } from "@waka/protocol/web-chat";

const presented = new Set<string>();

const SETTLED_TITLE_KEY: Record<ChatSignInEnding, TranslationKey> = {
  connected: "chatSignInConnected",
  cancelled: "chatSignInCancelled",
  expired: "chatSignInExpired",
  failed: "chatSignInFailed",
};

function SettledIcon({ ending }: { ending: ChatSignInEnding }) {
  if (ending === "connected") return <CheckCircle2 aria-hidden className="size-4 shrink-0 text-success-dot" strokeWidth={2} />;
  if (ending === "expired") return <Clock aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} />;
  if (ending === "failed") return <AlertTriangle aria-hidden className="size-4 shrink-0 text-warning-dot" strokeWidth={2} />;
  return <MinusCircle aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} />;
}

/**
 * A connect request in web chat (parseChatSignIn in packages/protocol/src/web-chat.ts): while open, shows the service and one button
 * that opens its sign-in page in a new tab; once settled, replaces the button with the final connection state.
 */
export function ChatSignInCard({
  service,
  messageId,
  orgId,
  url,
  settled = null,
}: {
  messageId?: string;
  orgId?: string | null;
  service: string;
  url: string;
  settled?: ChatSignInSettled | null;
}) {
  const { t } = useLocale();
  // The service's logo, looked up from the link (app/(app)/connect/[token]/icon); its first letter when there is none.
  const icon = `${new URL(url).pathname}/icon`;

  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (settled || !messageId || !card.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      if (presented.has(messageId)) return;
      presented.add(messageId);
      if (presented.size > 1000) presented.delete(presented.values().next().value!);
      trackProductEvent("waka_connection_prompt_presented", { org_id: orgId, source_surface: "web", kind: "unspecified" });
    });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [messageId, orgId, settled]);

  if (settled) {
    const scopeLabel = settled.scope === "team"
      ? t("chatSignInScopeTeam")
      : settled.scope === "personal"
        ? t("chatSignInScopePersonal")
        : null;
    const detail = settled.ending === "connected"
      ? [settled.account, scopeLabel].filter(Boolean).join(" · ")
      : settled.ending === "failed" || settled.ending === "expired" ? t("chatSignInRetry") : null;
    return (
      <div
        data-slot="chat-sign-in-card"
        data-state={settled.ending}
        className="mt-3 flex max-w-[460px] flex-wrap items-center gap-x-3.5 gap-y-3 rounded-xl border border-border bg-muted/40 p-4"
      >
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-white p-1.5">
          <ServiceIcon name={service} url={icon} className="size-full" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[15px] leading-snug font-semibold text-foreground">
            <SettledIcon ending={settled.ending} />
            <span className="truncate">{t(SETTLED_TITLE_KEY[settled.ending], { service })}</span>
          </p>
          {detail ? <p className={cn("mt-0.5 text-[13px] leading-snug text-muted-foreground", settled.ending === "connected" && "truncate")}>{detail}</p> : null}
        </div>
        {settled.service ? (
          <Link href={`/connector/${settled.service}`} className={cn(buttonVariants({ variant: "outline" }), "w-full sm:w-auto")}>
            {t("chatSignInOpenPage", { service })}
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={card} data-slot="chat-sign-in-card" data-state="open" className="mt-3 flex max-w-[460px] flex-wrap items-center gap-x-3.5 gap-y-3 rounded-xl border border-border bg-card p-4">
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-white p-1.5">
        <ServiceIcon name={service} url={icon} className="size-full" />
      </span>
      <p className="min-w-0 flex-1 text-[15px] leading-snug font-semibold">{t("chatSignInTitle", { service })}</p>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(buttonVariants({ size: "lg" }), "w-full sm:w-auto")}
      >
        {t("connectGoTo", { service })}
        <ArrowUpRight aria-hidden className="size-4" strokeWidth={2} />
      </a>
    </div>
  );
}
