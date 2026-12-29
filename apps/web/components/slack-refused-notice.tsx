"use client";

import { useSearchParams } from "next/navigation";

import { useSlackNotice } from "@/lib/analytics/slack-interactions";
import { useLocale } from "@/lib/i18n";
import { slackLoginNotice, slackResultNotice } from "@/lib/slack-connection-view";

/** Why Slack was not added, on the pages for someone without a team (`?slack=<result>`): they have one in another account. */
export function SlackRefusedNotice() {
  const { t } = useLocale();
  const result = useSearchParams().get("slack");
  const notice = slackLoginNotice(result);
  useSlackNotice("onboarding", notice ? slackResultNotice(result)?.result : undefined);
  return notice ? (
    <p role="alert" className="rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm text-foreground">
      {t(notice)}
    </p>
  ) : null;
}
