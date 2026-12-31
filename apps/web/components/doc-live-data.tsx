"use client";

import type { DocDataView } from "@waka/db";
import type { describeDocData } from "@/lib/api/doc-data";

import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { localTimeZone, useDocsText } from "@/components/docs-ui";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { momentText } from "@/lib/dates";
import { docsRequest, DocsRequestError } from "@/lib/docs-client";
import { localeTag } from "@/lib/locale";

type LiveData = { sources: Record<string, DocDataView>; nextRefreshAt: string | null; currentVersion: number };
/** The server allows a refresh every five minutes at most, so this only guards against a clock that is off. */
const MIN_WAIT_MS = 30_000, RETRY_MS = 60_000;

/**
 * Keeps the framed page's rows current. The frame has no session, so this page asks with the viewer's access and passes
 * the rows on. `url` is null for a page without live data and for earlier versions, which never get rows.
 */
export function useDocData(url: string | null, frame: RefObject<HTMLIFrameElement | null>, on: { denied: () => void; newer: (version: number) => void }) {
  const [state, setState] = useState<{ url: string; data: LiveData | null; failed: boolean } | null>(null);
  const latest = useRef<Record<string, DocDataView> | null>(null);
  const send = useCallback(() => {
    if (latest.current) frame.current?.contentWindow?.postMessage({ type: "waka:doc-data", sources: latest.current }, "*");
  }, [frame]);
  const denied = useEffectEvent(on.denied), newer = useEffectEvent(on.newer);

  useEffect(() => {
    latest.current = null;
    // Without Trusted Types the page could send rows away over WebRTC, so it gets none (packages/db/src/doc-data.ts).
    if (!url || !("trustedTypes" in window)) return;
    let live = true, timer: ReturnType<typeof setTimeout>, due = false;
    const later = (wait: number) => { timer = setTimeout(() => { if (document.visibilityState === "hidden") due = true; else void load(); }, wait); };
    async function load() {
      due = false;
      try {
        const data = await docsRequest<LiveData>(url!);
        if (!live) return;
        // A replaced version has no rows any more, so the reader offers the new one.
        if (Object.values(data.sources).every(view => view.updatedAt === null) && latest.current) newer(data.currentVersion);
        latest.current = data.sources;
        setState({ url: url!, data, failed: false });
        send();
        if (data.nextRefreshAt) later(Math.max(MIN_WAIT_MS, Date.parse(data.nextRefreshAt) - Date.now()));
      } catch (error) {
        if (!live) return;
        if (error instanceof DocsRequestError && [401, 403, 404].includes(error.status)) return denied();
        setState(current => ({ url: url!, data: current?.url === url ? current.data : null, failed: true }));
        later(RETRY_MS);
      }
    }
    const visible = () => { if (due && document.visibilityState === "visible") void load(); };
    void load();
    document.addEventListener("visibilitychange", visible);
    return () => { live = false; clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [url, send]);

  return { send, state: state?.url === url ? state : null };
}

/** One short phrase in the reader's toolbar: how old the rows on the page are. `missing` is the page's own report of a name without a source. */
export function DocDataStatus({ state, missing }: { state: ReturnType<typeof useDocData>["state"]; missing: boolean }) {
  const { locale, tr } = useDocsText();
  const views = Object.values(state?.data?.sources ?? {}), times = views.flatMap(view => view.updatedAt ?? []).sort();
  if (!state && !missing) return <span>{tr("Updating data…", "正在更新数据…", "Atualizando dados…", "Daten werden aktualisiert …")}</span>;
  if (!state || !times.length) return <span className="text-warning">{tr("Live data unavailable", "实时数据不可用", "Dados ao vivo indisponíveis", "Live-Daten nicht verfügbar")}</span>;
  if (missing || times.length < views.length) return <span className="text-warning">{tr("Some live data unavailable", "部分实时数据不可用", "Parte dos dados ao vivo indisponível", "Live-Daten teilweise nicht verfügbar")}</span>;
  const at = new Date(times[0]!), today = at.toDateString() === new Date().toDateString();
  const time = today ? new Intl.DateTimeFormat(localeTag(locale), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at) : momentText(at, locale);
  const stale = state.failed || views.some(view => view.stale);
  return (
    <time dateTime={times[0]} title={localTimeZone()} className={stale ? "text-warning" : undefined}>
      {stale ? tr(`Data out of date, from ${time}`, `数据未更新，停留在 ${time}`, `Dados desatualizados, de ${time}`, `Daten veraltet, Stand ${time}`)
        : tr(`Data updated ${time}`, `数据更新于 ${time}`, `Dados atualizados: ${time}`, `Daten aktualisiert: ${time}`)}
    </time>
  );
}

/**
 * A page with live data cannot open anything itself. A link could carry rows to another site, so the viewer sees the whole
 * address before it opens.
 */
export function DocLinkDialog({ href, onClose }: { href: string; onClose: () => void }) {
  const { tr } = useDocsText();
  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("Open this link?", "打开这个链接？", "Abrir este link?", "Diesen Link öffnen?")}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr("This page shows live data. A link can carry some of it to another website, so check the full address.", "这个页面包含实时数据，链接可能把数据带到其他网站。请核对完整地址。", "Esta página mostra dados ao vivo. Um link pode levar parte deles a outro site. Confira o endereço completo.", "Diese Seite zeigt Live-Daten. Ein Link kann Teile davon an eine andere Website übertragen. Prüfen Sie die vollständige Adresse.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="max-h-40 overflow-y-auto rounded-lg bg-muted p-3 font-mono text-[12px] break-all text-foreground">{href}</p>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("Cancel", "取消", "Cancelar", "Abbrechen")}</AlertDialogCancel>
          <AlertDialogAction onClick={() => { window.open(href, "_blank", "noopener,noreferrer"); onClose(); }}>{tr("Open link", "打开链接", "Abrir link", "Link öffnen")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The address a framed page may ask to open, or null. */
export function docLinkHref(value: unknown) {
  const url = typeof value === "string" && value.length <= 4096 ? URL.parse(value) : null;
  return url && ["http:", "https:"].includes(url.protocol) ? url.href : null;
}

export type DocDataReview = { confirm: string; sources: Awaited<ReturnType<typeof describeDocData>> };

/** Set when the server wants live data confirmed before the change. Nothing was changed yet. */
export function docDataReview(error: unknown) {
  return error instanceof DocsRequestError && error.message === "data_confirmation_required" ? error.body as DocDataReview : null;
}

/** What other people are about to see: each account, its fields and a few of the rows as plain text. */
export function DocDataReviewPanel({ review: { sources } }: { review: DocDataReview }) {
  const { tr } = useDocsText();
  return (
    <div role="alert" className="min-w-0 space-y-3 rounded-lg bg-warning-bg p-3 text-[13px]">
      <p className="text-warning">{tr("People with access will see this live data:", "有权限的人会看到这些实时数据：", "Quem tiver acesso verá estes dados ao vivo:", "Personen mit Zugriff sehen diese Live-Daten:")}</p>
      {sources.map(({ name, account, personal, fields, rows }) => (
        <div key={name} className="min-w-0 space-y-1.5">
          <p className="font-medium break-words text-foreground">
            {account}{personal ? <span className="font-normal text-muted-foreground"> · {tr("your personal account", "你的个人账号", "sua conta pessoal", "Ihr persönliches Konto")}</span> : null}
          </p>
          <div className="overflow-x-auto rounded-md border border-border bg-card" tabIndex={0} role="group" aria-label={name}>
            <table className="w-full text-left text-[12px]">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>{fields.map(field => <th key={field} scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">{field}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-border text-foreground">
                {rows.map((row, index) => <tr key={index}>{row.map((value, at) => <td key={at} className="max-w-48 truncate px-2.5 py-1.5">{value}</td>)}</tr>)}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
