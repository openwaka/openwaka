"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { WakaMark } from "@/components/waka-mark";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { rewardTotals, takeNewRewards, type StarterReward } from "@/lib/starter-rewards";

const SPARKS = [0, 45, 90, 135, 180, 225, 270, 315];

const REASON: Partial<Record<StarterReward["stage"], TranslationKey>> = {
  slack: "rewardSlack", chat_app: "rewardChatApp", team: "rewardTeam",
};

export function useCredits() {
  const { locale } = useLocale();
  return (credits: number) => new Intl.NumberFormat(locale).format(credits);
}

/** Sparks around what was just unlocked. Decoration only; nothing shows under reduced motion. */
export function RewardBurst() {
  return (
    <span aria-hidden className="pointer-events-none absolute top-1/2 left-1/2">
      {SPARKS.map((angle, index) => (
        <span
          key={angle}
          className={`reward-spark absolute -mt-0.5 -ml-0.5 size-1 rounded-full ${index % 2 ? "bg-success-dot" : "bg-primary"}`}
          style={{ "--spark-angle": `${angle}deg` } as React.CSSProperties}
        />
      ))}
    </span>
  );
}

/** What a setup step brings: its starter credits, blue while locked and green once added, or in words without credits. */
export function StepGain({ reward, text, fresh = false }: { reward?: StarterReward; text: string; fresh?: boolean }) {
  const { t } = useLocale();
  const format = useCredits();
  if (!reward) return <span className="text-[13px] text-muted-foreground">{text}</span>;
  const credits = format(reward.credits);
  if (!reward.unlockedAt) return <Badge variant="info" className="tabular-nums">{t("rewardCredits", { credits })}</Badge>;
  return (
    <span className="relative inline-flex">
      <Badge variant="success" className={fresh ? "reward-pop tabular-nums" : "tabular-nums"}>
        <Check aria-hidden />
        {t("rewardAdded", { credits })}
      </Badge>
      {fresh ? <RewardBurst /> : null}
    </span>
  );
}

/** Counts up to `value` from what the team had before, once. Reduced motion shows the final number at once. */
function CountUp({ from, value }: { from: number; value: number }) {
  const format = useCredits();
  const [shown, setShown] = React.useState(from);
  const current = React.useRef(from);
  React.useEffect(() => {
    const start = current.current;
    const still = start === value || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let began: number | null = null;
    const step = (now: number) => {
      began ??= now;
      const progress = still ? 1 : Math.min(1, (now - began) / 900);
      current.current = Math.round(start + (value - start) * (1 - (1 - progress) ** 3));
      setShown(current.current);
      if (progress < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [value]);
  return format(shown);
}

/** The team's starter credits so far, with one part of the track for each stage. `fresh` stages fill in as they show. */
export function RewardSummary({ rewards, fresh }: { rewards: StarterReward[]; fresh: readonly StarterReward["stage"][] }) {
  const { t } = useLocale();
  const format = useCredits();
  const { total, unlocked, locked } = rewardTotals(rewards);
  const added = rewardTotals(rewards.filter(({ stage }) => fresh.includes(stage))).unlocked;
  return (
    <section aria-label={t("setupCredits")} className="flex items-center gap-4 rounded-xl border border-border bg-card p-4 sm:gap-5 sm:p-5">
      <WakaMark className="size-12 shrink-0 sm:size-14" />
      <div className="min-w-0 flex-1 space-y-3">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-3xl font-semibold tracking-tight tabular-nums"><CountUp from={unlocked - added} value={unlocked} /></span>
          <span className="text-sm text-muted-foreground">{locked > 0 ? t("setupCreditsOf", { total: format(total) }) : t("setupCreditsAll")}</span>
        </p>
        <span aria-hidden className="flex gap-1">
          {rewards.map(({ stage, credits, unlockedAt }) => (
            <span key={stage} style={{ flexGrow: credits }} className="h-2 basis-0 overflow-hidden rounded-full bg-muted">
              {unlockedAt ? <span className={`block h-full rounded-full bg-primary ${fresh.includes(stage) ? "reward-fill" : ""}`} /> : null}
            </span>
          ))}
        </span>
      </div>
    </section>
  );
}

/** Announces starter credits unlocked since this browser last looked, on any page but setup, which shows them itself. */
export function RewardToasts({ orgId, rewards }: { orgId: string; rewards: StarterReward[] }) {
  const { t } = useLocale();
  const router = useRouter();
  const format = useCredits();
  const announce = React.useEffectEvent((team: string, current: StarterReward[]) => {
    const { locked } = rewardTotals(current);
    for (const { stage, credits } of takeNewRewards(team, current)) {
      const reason = REASON[stage];
      trackProductEvent("waka_starter_reward_shown", { org_id: team, surface: "toast", stage });
      toast(t("rewardCredits", { credits: format(credits) }), {
        icon: <span className="relative inline-flex"><WakaMark cut="extrabold" className="size-5" /><RewardBurst /></span>,
        description: reason ? t(reason) : undefined,
        duration: 8_000,
        action: locked > 0 ? {
          label: t("rewardNext"),
          onClick: () => {
            trackProductEvent("waka_starter_reward_next_clicked", { org_id: team, stage });
            router.push("/setup");
          },
        } : undefined,
      });
    }
  });
  React.useEffect(() => announce(orgId, rewards), [orgId, rewards]);
  return null;
}
