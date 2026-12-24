"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useState } from "react";
import type { DocVisibility as Visibility } from "@waka/db";
import { Globe, Lock, Users } from "lucide-react";
import { cn } from "cn";

import { PersonAvatar } from "@/components/person-avatar";
import { docsErrorText, DocsRequestError } from "@/lib/docs-client";
import { localeTag, type Locale } from "@/lib/locale";
import { useLocale } from "@/lib/i18n";

/** Every Docs label supplies all supported interface languages. */
export function useDocsText() {
  const { locale, t } = useLocale();
  const zh = locale === "zh";
  return { zh, locale, docsTitle: t("navDocs"), tr: (en: string, cn: string, pt: string, de: string) => (zh ? cn : locale === "pt-BR" ? pt : locale === "de" ? de : en) };
}

/** A site people sign in to. It runs at its own address, so there is no page to show, download or make public here. */
export function hasSignIn(doc: { version?: { number: number; sourceFormat?: string } | null }) {
  return doc.version?.sourceFormat === "app";
}

/** Exact local date and time, including seconds (e.g. "Jan 2, 2024, 11:04:05" in English or year-month-day order in Chinese). */
export function formatDocTime(value: string | Date, locale: Locale, seconds = true): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(localeTag(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" as const } : {}),
    hourCycle: "h23",
  }).format(date);
}

/** Date only, matching Members (e.g. "Nov 17, 2026" in English or year-month-day order in Chinese). */
export function formatDocDate(value: string | Date, locale: Locale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(localeTag(locale), { year: "numeric", month: "short", day: "numeric" }).format(date);
}

/** The viewer's time zone, shown as the tooltip of exact timestamps. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
}

export function DocVisibility({ visibility, className }: { visibility: Visibility; className?: string }) {
  const { tr } = useDocsText();
  const shared = visibility === "public";
  const Icon = shared ? Globe : visibility === "specific" ? Lock : Users;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-[13px]", shared ? "text-success" : "text-muted-foreground", className)}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{visibility === "specific" ? tr("Specific people", "仅指定人", "Pessoas específicas", "Bestimmte Personen") : shared ? tr("Public link enabled", "已公开分享", "Link público ativado", "Öffentlicher Link aktiv") : tr("Team members only", "仅团队可见", "Somente membros da equipe", "Nur Teammitglieder")}</span>
    </span>
  );
}

export function DocCreator({ id, name }: { id: string | null; name: string | null }) {
  const { tr } = useDocsText();
  if (!name) return <span className="text-[13px] text-muted-foreground">{tr("Deleted user", "已删除用户", "Usuário excluído", "Gelöschter Nutzer")}</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <PersonAvatar id={id ?? name} label={name} className="size-6 text-[11px]" />
      <span className="truncate text-[13px] text-foreground">{name}</span>
    </span>
  );
}

/**
 * Downloads a published snapshot. Switching versions clears the previous download error.
 */
export function useDocDownload(id: string, title: string, { version, snapshot, format = "html", track = true }: {
  version?: number;
  snapshot?: string;
  track?: boolean;
  format?: "html" | "pdf";
} = {}) {
  const { locale, tr } = useDocsText();
  const key = `${id}/${version ?? snapshot ?? "latest"}`;
  const [state, setState] = useState({ key, busy: false, error: "" });
  const current = state.key === key ? state : { key, busy: false, error: "" };

  async function download(): Promise<string | null> {
    if (current.busy) return null;
    if (track && current.error) trackProductEvent("waka_recovery_action_taken", { action: "retry", surface: "docs", failure_class: "download" });
    setState({ key, busy: true, error: "" });
    try {
      const endpoint = format === "pdf" ? "pdf" : "file";
      const query = version ? `?version=${version}` : snapshot ? `?snapshot=${encodeURIComponent(snapshot)}` : "";
      const response = await fetch(`/api/docs/${id}/${endpoint}${query}`, { cache: "no-store" });
      if (!response.ok) throw new DocsRequestError(response.status, "download_failed");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const encoded = response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      anchor.href = objectUrl;
      anchor.download = encoded ? decodeURIComponent(encoded) : `${title}${version ? `-v${version}` : ""}.${format}`;
      document.body.append(anchor);
      anchor.click();
      if (track) trackProductEvent("waka_result_action", { action: format === "pdf" ? "export_pdf" : "download", object_kind: "doc", surface: "docs", evidence: "browser_handoff" });
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      setState({ key, busy: false, error: "" });
      return null;
    } catch (error) {
      if (track) trackProductEvent("waka_result_action", { action: format === "pdf" ? "export_pdf" : "download", object_kind: "doc", surface: "docs", evidence: "requested", outcome: "failure" });
      const message = docsErrorText(error, locale);
      setState({ key, busy: false, error: message });
      return message;
    }
  }

  const label = format === "pdf"
    ? current.busy
      ? tr("Preparing PDF…", "正在生成 PDF…", "Preparando PDF…", "PDF wird vorbereitet …")
      : tr("Export as PDF", "导出为 PDF", "Exportar como PDF", "Als PDF exportieren")
    : current.busy
    ? tr("Downloading…", "下载中…", "Baixando…", "Wird heruntergeladen …")
    : current.error
      ? tr("Retry download", "重试下载", "Tentar baixar novamente", "Download wiederholen")
      : version
        ? tr(`Download v${version} HTML`, `下载 v${version} HTML`, `Baixar HTML da v${version}`, `HTML von v${version} herunterladen`)
        : tr("Download HTML", "下载 HTML", "Baixar HTML", "HTML herunterladen");
  return { busy: current.busy, error: current.error, label, download };
}
