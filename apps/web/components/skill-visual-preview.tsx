"use client";

import * as React from "react";
import Image from "next/image";
import { Check, FileSpreadsheet, MapPin, Play, Sparkles } from "lucide-react";
import { cn } from "cn";

import type { Locale } from "@/lib/locale";
import type { SkillShowcaseCover } from "@/lib/skill-showcase";

type PreviewProps = {
  name: string;
  source: "managed" | "team";
  locale: Locale;
  cover?: SkillShowcaseCover;
  compact?: boolean;
  className?: string;
};

/**
 * Visual preview for each playbook card: uses the approved cover illustration via next/image when available,
 * and falls back to miniature HTML/SVG previews for skills without a cover image.
 */
export function SkillVisualPreview({ name, source, locale, cover, compact = false, className }: PreviewProps) {
  if (cover) {
    const frame = compact ? "aspect-[16/10]" : "aspect-[16/9]";
    return (
      <div
        className={cn(
          "relative w-full overflow-hidden border-b border-border bg-white select-none",
          frame,
          className,
        )}
      >
        <Image
          src={cover.src}
          alt={cover.alt}
          fill
          sizes={compact ? "(min-width: 768px) 320px, 100vw" : "(min-width: 768px) 460px, 100vw"}
          className="object-cover object-center transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
        />
      </div>
    );
  }
  const height = compact ? "h-[146px]" : "h-[168px]";
  const previewLabel = locale === "zh" ? "效果示意" : locale === "de" ? "Beispiel" : locale === "pt-BR" ? "Exemplo" : "Preview";
  return (
    <div
      aria-hidden
      className={cn(
        "relative w-full overflow-hidden border-b border-border bg-[#f4f5f7] select-none dark:bg-muted/35",
        height,
        className,
      )}
    >
      {/* Subtle architectural dot-grid backdrop */}
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.45]"
        style={{ backgroundImage: "radial-gradient(#c8cdd6 1px, transparent 1px)", backgroundSize: "14px 14px" }}
      />
      <div className="relative flex h-full w-full items-center justify-center px-3 pt-3 pb-6">
        {source === "managed" ? renderPreview(name, locale) : <TeamSkillPreview name={name} locale={locale} />}
      </div>
      <span className="pointer-events-none absolute right-1.5 bottom-1 bg-[#f4f5f7]/90 px-1.5 py-0.5 text-xs font-medium tracking-wide text-muted-foreground/80">
        {previewLabel}
      </span>
    </div>
  );
}

function renderPreview(name: string, locale: Locale) {
  switch (name) {
    case "influencer-outreach":
      return <InfluencerPreview locale={locale} />;
    case "ad-library-spy":
      return <AdLibraryPreview locale={locale} />;
    case "b2b-lead-finder":
      return <B2bLeadsPreview locale={locale} />;
    case "amazon-category-report":
      return <AmazonReportPreview locale={locale} />;
    default:
      return <TeamSkillPreview name={name} locale={locale} />;
  }
}

function InfluencerPreview({ locale }: { locale: Locale }) {
  const verified = locale === "zh" ? "WaveInflu 实测" : locale === "de" ? "WaveInflu · JP" : locale === "pt-BR" ? "WaveInflu · JP" : "WaveInflu · JP";
  const headers = locale === "zh"
    ? ["达人", "场均", "互动", "邮箱"]
    : locale === "de"
      ? ["Creator", "Aufrufe", "ER", "E-Mail"]
      : locale === "pt-BR"
      ? ["Criador", "Views", "ER", "E-mail"]
      : ["Creator", "Views", "ER", "Email"];
  const rows = [
    { handle: "@tokioskin", views: "56.7K", er: "9.4%", hasEmail: false, color: "bg-[#1029d6]" },
    { handle: "@nari.beauty", views: "85.0K", er: "1.0%", hasEmail: false, color: "bg-[#127a3a]" },
    { handle: "@salu__thapa28", views: "1.1K", er: "22.8%", hasEmail: true, color: "bg-[#6b46c1]" },
  ];
  return (
    <div className="flex h-full w-full max-w-[360px] flex-col overflow-hidden border border-border/90 bg-card shadow-[0_2px_10px_rgba(17,17,17,0.05)]">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-[#f9fafb] px-2 py-1.5 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <FileSpreadsheet className="size-3 shrink-0 text-[#127a3a]" />
          <span className="truncate font-mono">influencers_shortlist.xlsx</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 bg-[#e8f5ee] px-1.5 py-0.5 font-medium whitespace-nowrap text-[#127a3a]">
          <Check className="size-2.5" />
          {verified}
        </span>
      </div>
      <div className="grid grid-cols-[1.55fr_0.75fr_0.65fr_0.7fr] gap-1.5 border-b border-border bg-muted/50 px-2 py-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {headers.map((h) => <span key={h} className="truncate">{h}</span>)}
      </div>
      <div className="flex flex-1 flex-col divide-y divide-border/70">
        {rows.map((row) => (
          <div key={row.handle} className="grid flex-1 grid-cols-[1.55fr_0.75fr_0.65fr_0.7fr] items-center gap-1.5 px-2 text-xs">
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
              <span className={cn("size-3 shrink-0 rounded-full opacity-90", row.color)} />
              <span className="truncate">{row.handle}</span>
            </span>
            <span className="font-mono text-foreground/90 tabular-nums">{row.views}</span>
            <span className="font-mono text-[#127a3a] tabular-nums">{row.er}</span>
            {row.hasEmail ? (
              <span className="inline-flex items-center gap-0.5 text-xs font-medium text-[#127a3a]">
                <Check className="size-2.5 shrink-0" />
                OK
              </span>
            ) : (
              <span className="font-mono text-xs text-muted-foreground">—</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function AdLibraryPreview({ locale }: { locale: Locale }) {
  const active1 = locale === "zh" ? "Meta · 投放 24 天" : locale === "de" ? "Meta · 24 Tage aktiv" : locale === "pt-BR" ? "Meta · 24d ativo" : "Meta · 24d active";
  const active2 = locale === "zh" ? "Meta · 投放 38 天" : locale === "de" ? "Meta · 38 Tage aktiv" : locale === "pt-BR" ? "Meta · 38d ativo" : "Meta · 38d active";
  const hook1 = locale === "zh" ? "Cruiser：记忆棉全天舒适" : locale === "de" ? "Cruiser: Ganztägiger Memory-Foam-Komfort" : locale === "pt-BR" ? "Cruiser: Conforto o dia todo" : "Cruiser: All-day memory foam";
  const hook2 = locale === "zh" ? "Dasher NZ：轻量透气通勤" : locale === "de" ? "Dasher NZ: Leicht und atmungsaktiv" : locale === "pt-BR" ? "Dasher NZ: Leve e respirável" : "Dasher NZ: Breathable comfort";
  const footer = locale === "zh" ? "Allbirds 实测 · 5 条在投广告 + 落地页" : locale === "de" ? "Allbirds · 5 aktive Anzeigen + Landingpages" : locale === "pt-BR" ? "Allbirds · 5 anúncios ativos + links" : "Allbirds · 5 active ads + landing audit";
  return (
    <div className="flex h-full w-full max-w-[360px] flex-col gap-2">
      <div className="grid flex-1 grid-cols-2 gap-2">
        <div className="flex flex-col overflow-hidden border border-border/90 bg-card shadow-[0_2px_8px_rgba(17,17,17,0.04)]">
          <div className="flex items-center justify-between border-b border-border/70 px-2 py-1 text-xs font-medium text-foreground">
            <span className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-[#1029d6]" />
              {active1}
            </span>
          </div>
          <div className="relative flex flex-1 items-center justify-center bg-[#eef1fd]">
            <div className="flex size-7 items-center justify-center rounded-full bg-[#1029d6] text-white">
              <Play className="ml-0.5 size-3 fill-current" />
            </div>
            <span className="absolute right-1.5 bottom-1 bg-card/90 px-1 py-0.5 font-mono text-xs text-foreground">0:30</span>
          </div>
          <p className="truncate px-2 py-1 text-xs font-medium text-foreground/90">{hook1}</p>
        </div>

        <div className="flex flex-col overflow-hidden border border-border/90 bg-card shadow-[0_2px_8px_rgba(17,17,17,0.04)]">
          <div className="flex items-center justify-between border-b border-border/70 px-2 py-1 text-xs font-medium text-foreground">
            <span className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-[#111111]" />
              {active2}
            </span>
          </div>
          <div className="relative flex flex-1 items-center justify-center bg-[#f1f3f5]">
            <div className="flex size-7 items-center justify-center rounded-full bg-[#111111] text-white">
              <Play className="ml-0.5 size-3 fill-current" />
            </div>
            <span className="absolute right-1.5 bottom-1 bg-card/90 px-1 py-0.5 font-mono text-xs text-foreground">VIDEO</span>
          </div>
          <p className="truncate px-2 py-1 text-xs font-medium text-foreground/90">{hook2}</p>
        </div>
      </div>
      <div className="flex items-center justify-between border border-border/90 bg-card px-2 py-1 text-xs text-muted-foreground">
        <span className="truncate font-medium text-foreground">{footer}</span>
        <span className="shrink-0 font-mono text-[#1029d6]">Setall Doc</span>
      </div>
    </div>
  );
}

function B2bLeadsPreview({ locale }: { locale: Locale }) {
  const city = locale === "zh" ? "慕尼黑 · 20 家" : locale === "de" ? "München · 20 Leads" : locale === "pt-BR" ? "Munique · 20 leads" : "Munich · 20 leads";
  const leads = [
    { name: "Outdoor & Sports Co.", rating: "4.7", site: "outdoor-sports-company.com" },
    { name: "Globetrotter München", rating: "4.4", site: "globetrotter.de" },
    { name: "Klättermusen München", rating: "5.0", site: "klattermusen.com" },
  ];
  return (
    <div className="grid h-full w-full max-w-[360px] grid-cols-[118px_1fr] overflow-hidden border border-border/90 bg-card shadow-[0_2px_10px_rgba(17,17,17,0.05)]">
      {/* Crisp vector mini-map */}
      <div className="relative overflow-hidden border-r border-border bg-[#eef2f6]">
        <svg viewBox="0 0 120 140" className="h-full w-full" fill="none">
          <path d="M-10 35 L130 22 M-10 78 L130 92 M34 -10 L26 150 M82 -10 L96 150" stroke="#d5dde7" strokeWidth="5" />
          <path d="M-10 55 Q45 50 75 80 T130 115" stroke="#c3d4f8" strokeWidth="7" />
          <rect x="40" y="34" width="32" height="22" fill="#e1ecdf" />
        </svg>
        <MapPin className="absolute top-6 left-7 size-4 fill-[#1029d6] text-white drop-shadow-sm" />
        <MapPin className="absolute top-14 left-16 size-4 fill-[#1029d6] text-white drop-shadow-sm" />
        <MapPin className="absolute bottom-8 left-10 size-4 fill-[#127a3a] text-white drop-shadow-sm" />
        <span className="absolute right-1.5 bottom-1.5 left-1.5 truncate bg-card/95 px-1.5 py-0.5 text-center text-xs font-medium text-foreground">
          {city}
        </span>
      </div>
      {/* Verified lead list */}
      <div className="flex flex-col divide-y divide-border/70">
        <div className="flex items-center justify-between gap-1 bg-[#f9fafb] px-2 py-1.5 text-xs font-medium text-muted-foreground">
          <span className="truncate font-mono text-foreground">leads_verified.xlsx</span>
          <span className="shrink-0 whitespace-nowrap text-[#127a3a]">✓ Maps + Web</span>
        </div>
        {leads.map((lead) => (
          <div key={lead.name} className="flex flex-1 items-center justify-between gap-2 px-2 text-xs">
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{lead.name}</p>
              <p className="truncate font-mono text-xs text-muted-foreground">{lead.site}</p>
            </div>
            <span className="shrink-0 font-mono text-xs font-medium text-foreground/80">★ {lead.rating}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function AmazonReportPreview({ locale }: { locale: Locale }) {
  const kpis = locale === "zh"
    ? [{ k: "TOP20 占比", v: "62%" }, { k: "预估净利", v: "31%" }, { k: "1688 成本", v: "$4.8" }]
    : locale === "de"
      ? [{ k: "TOP20-Anteil", v: "62%" }, { k: "Marge", v: "31%" }, { k: "COGS 1688", v: "$4.8" }]
      : locale === "pt-BR"
      ? [{ k: "TOP20", v: "62%" }, { k: "Margem", v: "31%" }, { k: "COGS 1688", v: "$4.8" }]
      : [{ k: "TOP20 Share", v: "62%" }, { k: "Est. Margin", v: "31%" }, { k: "1688 COGS", v: "$4.8" }];
  const bars = [
    { label: "$19", h: "h-7", active: false },
    { label: "$29", h: "h-12", active: true },
    { label: "$39", h: "h-9", active: false },
    { label: "$55+", h: "h-5", active: false },
  ];
  return (
    <div className="flex h-full w-full max-w-[360px] flex-col overflow-hidden border border-border/90 bg-card shadow-[0_2px_10px_rgba(17,17,17,0.05)]">
      <div className="h-1 w-full bg-[#1029d6]" />
      <div className="grid grid-cols-3 divide-x divide-border border-b border-border bg-[#fafafa] py-1.5 text-center">
        {kpis.map((item) => (
          <div key={item.k} className="px-1">
            <p className="text-xs text-muted-foreground">{item.k}</p>
            <p className="font-mono text-xs font-semibold text-foreground tabular-nums">{item.v}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-1 items-end justify-around gap-3 px-5 pt-2 pb-2">
        {bars.map((bar) => (
          <div key={bar.label} className="flex flex-1 flex-col items-center gap-1">
            <div className={cn("w-full max-w-[34px]", bar.h, bar.active ? "bg-[#1029d6]" : "bg-[#c9cdf5]")} />
            <span className="font-mono text-xs text-muted-foreground">{bar.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function TeamSkillPreview({ name, locale }: { name: string; locale: Locale }) {
  const steps = locale === "zh"
    ? ["01 读取团队口径", "02 调用已连工具", "03 按固定格式交付"]
    : locale === "de"
      ? ["01 Teamregeln laden", "02 Verbundene Tools ausführen", "03 Im Teamformat liefern"]
      : locale === "pt-BR"
      ? ["01 Regras da equipe", "02 Executar ferramentas", "03 Entrega padronizada"]
      : ["01 Load team rules", "02 Run connected tools", "03 Deliver in team format"];
  return (
    <div className="flex h-full w-full max-w-[330px] flex-col justify-between border border-border/90 bg-card p-2 shadow-[0_2px_8px_rgba(17,17,17,0.04)]">
      <div className="flex items-center justify-between border-b border-border/70 pb-1.5">
        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#1029d6]">
          <Sparkles className="size-3" />/{name}
        </span>
        <span className="text-xs text-muted-foreground">SKILL.md</span>
      </div>
      <div className="flex flex-col gap-1">
        {steps.map((step) => (
          <div key={step} className="flex items-center gap-2 bg-sidebar/80 px-2 py-0.5 text-xs text-foreground/85">
            <span className="size-1.5 rounded-full bg-[#1029d6]" />
            <span>{step}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
