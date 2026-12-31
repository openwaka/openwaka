"use client";

import type { DocKind, DocSourceFormat, DocVisibility } from "@waka/db";
import { signInFailed, signInStarted } from "@/lib/analytics/access-flow";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Bot,
  Check,
  CloudOff,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  FileDown,
  Globe,
  History,
  Link2,
  Loader2,
  Lock,
  MoreHorizontal,
  Paperclip,
  Pencil,
  RotateCw,
  Share2,
  Trash2,
  TriangleAlert,
  Users,
} from "lucide-react";
import { cn } from "cn";

import { AnswerNote } from "@/components/answer-note";
import { ChannelLogo } from "@/components/brand-icons";
import { DocEditInstructionDialog, DocManageDialog } from "@/components/doc-actions";
import { DocDataStatus, DocLinkDialog, docLinkHref, useDocData } from "@/components/doc-live-data";
import { DocShareDialog } from "@/components/doc-share-dialog";
import { hasSignIn, localTimeZone, useDocDownload, useDocsText } from "@/components/docs-ui";
import { PersonAvatar } from "@/components/person-avatar";
import { DocStatusIllustration, STATUS_ACTION_CLASS, StatusPage } from "@/components/status-page";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WakaMark } from "@/components/waka-mark";
import { useIsMobile } from "@/hooks/use-mobile";
import { authClient } from "@/lib/auth/client";
import { momentText } from "@/lib/dates";
import { docsErrorText, docsRequest, DocsRequestError } from "@/lib/docs-client";
import { docUrl } from "@/lib/docs-origin";
import { DOC_ACCESS_COPY } from "@waka/protocol/doc-access-copy";
import { docReaderPath } from "@/lib/doc-path";
import { visibleEmail } from "@/lib/utils";

type Attachment = { name: string; size: number };
type SitePreviewInfo = { previewUrl: string; baseVersion: number; changes: string; title?: string; sourceSha256: string; createdAt: string };
type Detail = { viewerRelation: "creator" | "other_member" | "service_created" | "visitor"; id: string; title: string; kind: DocKind; siteUrl?: string | null; sitePreview?: SitePreviewInfo | null; live: boolean; visibility: DocVisibility; createdByUserId?: string | null; sharedMembers?: { memberId: string }[]; organizationId?: string; organizationName?: string; member: boolean; canManage: boolean; currentVersion: number; attachments?: Attachment[]; attachmentsStatus?: "available" | "unavailable"; version: { number: number; createdAt: string; snapshot?: string; sourceFormat: DocSourceFormat } };
type History = { number: number; createdAt: string; publisherName: string | null };
type Action = "rename" | "restore" | "delete";

/** One band under the toolbar: version state, update notices and errors, each on its own line. */
const BAND = "flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2 text-[13px]";

/**
 * The reading page: a workbench toolbar over the published snapshot. The snapshot is the sandboxed HTML from
 * `/p/<id>/raw` in an iframe, so its content never runs with the viewer's session. A site with sign-in runs at its own
 * address instead, so the page links to it.
 */
export function DocReader({ docId, publicOrigin, publicDocs, customDomains = false, siteCustomDomains = false, slackSignIn = false }: { customDomains?: boolean; siteCustomDomains?: boolean; docId: string; publicOrigin: string | null; publicDocs: boolean; slackSignIn?: boolean }) {
  const { locale, tr, docsTitle } = useDocsText();
  const mobile = useIsMobile();
  const observedOpen = useRef(false);
  const observedFailure = useRef(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const [selected, setSelected] = useState<number>();
  useEffect(() => { observedOpen.current = false; }, [docId]);
  useEffect(() => { observedFailure.current = false; }, [docId, selected]);
  const [reload, setReload] = useState(0);
  const [doc, setDoc] = useState<Detail | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [historyError, setHistoryError] = useState(false);
  const [failed, setFailed] = useState<"access" | "error" | null>(null);
  const [failedStatus, setFailedStatus] = useState<number | null>(null);
  const [slackWorkspace, setSlackWorkspace] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [versions, setVersions] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState("");
  const [checkError, setCheckError] = useState("");
  const [newVersion, setNewVersion] = useState<number>();
  const [initialized, setInitialized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [attachmentBusy, setAttachmentBusy] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<{ key: string; message: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // The version whose page asks for live data that no longer has a source.
  const [missingData, setMissingData] = useState<string | null>(null);
  // Members pin the version they see; visitors pin the snapshot the metadata described.
  const pinned = doc && (doc.member ? `version=${doc.version.number}` : `snapshot=${encodeURIComponent(doc.version.snapshot ?? "")}`);
  const latestShown = doc?.version.number === doc?.currentVersion;
  const dataMissing = !!pinned && missingData === pinned, showsData = latestShown && (doc?.live || dataMissing);
  const liveData = useDocData(doc?.live && latestShown ? `/api/docs/${docId}/data?${pinned}` : null, frame, {
    denied: () => setReload((n) => n + 1), newer: (version) => { if (doc && version > doc.currentVersion) setNewVersion(version); },
  });
  const downloadVersion = doc?.member ? { version: doc.version.number, track: !publicDocs } : { snapshot: doc?.version.snapshot, track: !publicDocs };
  const download = useDocDownload(docId, doc?.title ?? "", downloadVersion);
  const pdf = useDocDownload(docId, doc?.title ?? "", { ...downloadVersion, format: "pdf" });
  const backLabel = tr("Back to Docs", "返回文档", "Voltar para documentos", "Zurück zu Docs");
  const attachmentsUnavailableText = tr("Attachments are temporarily unavailable. Retry or choose another version.", "附件列表暂时不可用，请重试或选择其他版本。", "Os anexos estão temporariamente indisponíveis. Tente novamente ou escolha outra versão.", "Die Anhänge sind vorübergehend nicht verfügbar. Versuchen Sie es erneut oder wählen Sie eine andere Version.");

  useEffect(() => {
    const sync = () => {
      const v = new URLSearchParams(location.search).get("version");
      setSelected(v ? Number(v) : undefined);
      setInitialized(true);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  function selectVersion(version?: number) {
    const url = new URL(location.href);
    if (version) url.searchParams.set("version", String(version));
    else url.searchParams.delete("version");
    window.history.pushState(null, "", url);
    setSelected(version);
    setCopied(false);
    setError("");
    setNewVersion(undefined);
  }

  useEffect(() => {
    if (!initialized) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Clear the previous document while the selected revision loads.
    setDoc(null);
    setFailed(null);
    setFailedStatus(null);
    setHistory([]);
    setHistoryError(false);
    setCheckError("");
    setAttachmentError(null);
    void docsRequest<Detail>(`/api/docs/${docId}${selected ? `?version=${selected}` : ""}`)
      .then(async (d) => {
        if (!live) return;
        setDoc(d);
        setNewVersion(undefined);
        if (d.member && d.organizationId) {
          try {
            const h = await docsRequest<{ items: History[] }>(`/api/orgs/${d.organizationId}/docs/${docId}`);
            if (live) setHistory(h.items);
          } catch {
            if (live) setHistoryError(true);
          }
        }
      })
      .catch(async (e: unknown) => {
        if (!live) return;
        const status = e instanceof DocsRequestError ? e.status : null;
        const unavailable = status !== null && [401, 403, 404].includes(status);
        if (!publicDocs && !observedFailure.current) {
          observedFailure.current = true;
          trackProductEvent("waka_doc_access_failed", { surface: "reader", reason_class: unavailable ? "unavailable" : "load_failed" });
        }
        const workspace = unavailable && slackSignIn
          ? await docsRequest<{ name: string | null }>(`/api/docs/${docId}/slack-workspace`).catch(() => null) : null;
        if (!live) return;
        setSlackWorkspace(workspace?.name ?? null);
        setFailed(unavailable ? "access" : "error");
        setFailedStatus(status);
      });
    return () => {
      live = false;
    };
  }, [docId, selected, reload, initialized, publicDocs, slackSignIn]);

  useEffect(() => {
    if (!doc || deleted) return;
    let live = true;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const latest = await docsRequest<Detail>(`/api/docs/${docId}`);
        if (live) {
          setNewVersion(latest.currentVersion > doc.currentVersion ? latest.currentVersion : undefined);
          setCheckError("");
        }
      } catch (e) {
        if (live) setCheckError(docsErrorText(e, locale, "read"));
      }
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [docId, doc, deleted, locale]);

  async function downloadAttachment(name: string) {
    if (!doc || attachmentBusy) return;
    const params = new URLSearchParams();
    if (doc.member) params.set("version", String(doc.version.number));
    if (doc.version.snapshot) params.set("snapshot", doc.version.snapshot);
    const key = `${doc.version.number}/${name}`;
    setAttachmentBusy(name);
    setAttachmentError(null);
    try {
      const response = await fetch(`/api/docs/${docId}/attachments/${encodeURIComponent(name)}?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new DocsRequestError(response.status, "download_failed");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const encoded = response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      anchor.href = objectUrl;
      anchor.download = encoded ? decodeURIComponent(encoded) : name;
      document.body.append(anchor);
      anchor.click();
      if (!publicDocs) trackProductEvent("waka_result_action", { action: "download", object_kind: "file", surface: "docs", evidence: "browser_handoff", org_id: doc.organizationId });
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (err) {
      if (!publicDocs) trackProductEvent("waka_result_action", { action: "download", object_kind: "file", surface: "docs", evidence: "requested", outcome: "failure", org_id: doc.organizationId });
      setAttachmentError({ key, message: docsErrorText(err, locale) });
    } finally {
      setAttachmentBusy(null);
    }
  }

  function trackOpened() {
    if (publicDocs || doc?.id !== docId || observedOpen.current) return;
    observedOpen.current = true;
    trackProductEvent("waka_doc_opened", { org_id: doc.organizationId, visibility: doc.visibility, viewer_relation: doc.viewerRelation, live: doc.live });
  }

  // The framed snapshot has no session, so its attachment links ask this page to download (public/doc-reader/frame.js).
  // Only a name in this version's attachment list is accepted. With the list unavailable, the notice under the
  // toolbar already says so and offers Retry.
  const onFrameMessage = useEffectEvent((event: MessageEvent) => {
    if (!doc || event.source !== frame.current?.contentWindow) return;
    const data = event.data as { type?: unknown; name?: unknown; href?: unknown; missing?: unknown } | null;
    if (data?.type === "waka:doc-ready") {
      liveData.send();
      trackOpened();
      return;
    }
    if (data?.type === "waka:doc-data-state") {
      setMissingData(data.missing === true && pinned ? pinned : null);
      return;
    }
    if (data?.type === "waka:doc-link") {
      // Only a click can ask, and only one question at a time.
      if ((doc.live || dataMissing) && navigator.userActivation?.isActive !== false) setLink((open) => open ?? docLinkHref(data.href));
      return;
    }
    if (doc.version.sourceFormat === "html" || data?.type !== "waka:doc-attachment" || typeof data.name !== "string") return;
    if (doc.attachments?.some((item) => item.name === data.name)) void downloadAttachment(data.name);
  });
  useEffect(() => {
    window.addEventListener("message", onFrameMessage);
    return () => window.removeEventListener("message", onFrameMessage);
  }, []);

  // A site with sign-in has no frame that reports when it is ready.
  const onShown = useEffectEvent(() => { if (doc && hasSignIn(doc)) trackOpened(); });
  useEffect(() => {
    if (doc) document.title = doc.title;
    onShown();
  }, [doc]);

  async function backToDocs() {
    if (!doc?.organizationId || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await authClient.organization.setActive({ organizationId: doc.organizationId });
      if (result.error) throw new Error("switch_failed");
      location.assign("/pages");
    } catch {
      setError(tr("Could not switch to this doc's team. Please retry.", "切换到文档所属团队失败，请重试。", "Não foi possível mudar para a equipe deste documento. Tente novamente.", "Der Wechsel zum Team dieses Dokuments ist fehlgeschlagen. Bitte versuchen Sie es erneut."));
      setBusy(false);
    }
  }

  async function copyLink() {
    if (!doc) return;
    try {
      await navigator.clipboard.writeText(doc.siteUrl ?? (publicDocs && location.pathname === "/" ? location.origin + "/"
        : docUrl(docId, { visibility: doc.visibility, primaryOrigin: location.origin, publicOrigin, version: selected })));
      if (!publicDocs) trackProductEvent("waka_result_action", { action: "copy_link", object_kind: "doc", surface: "docs", evidence: "clipboard", outcome: "success", org_id: doc.organizationId });
      setCopied(true);
    } catch {
      if (!publicDocs) trackProductEvent("waka_result_action", { action: "copy_link", object_kind: "doc", surface: "docs", evidence: "clipboard", outcome: "failure", org_id: doc.organizationId });
      setError(tr("Could not copy link", "复制链接失败", "Não foi possível copiar o link", "Link konnte nicht kopiert werden"));
    }
  }

  function open(next: Action) {
    setError("");
    setNotice("");
    setAction(next);
  }


  if (deleted) {
    return (
      <StatusPage
        illustration={<DocStatusIllustration tone="muted" badge={<Trash2 />} />}
        title={doc?.kind === "site" ? tr("Site deleted", "站点已删除", "Site excluído", "Website gelöscht") : tr("Doc deleted", "文档已删除", "Documento excluído", "Dokument gelöscht")}
        description={doc && hasSignIn(doc) ? tr("The site and all data people entered in it were deleted. The link no longer works.", "站点及其中录入的所有数据已删除，链接已失效。", "O site e todos os dados inseridos nele foram excluídos. O link não funciona mais.", "Die Website und alle darin eingegebenen Daten wurden gelöscht. Der Link funktioniert nicht mehr.")
          : tr("All versions were deleted and the link no longer works.", "所有版本已删除，链接已失效。", "Todas as versões foram excluídas e o link não funciona mais.", "Alle Versionen wurden gelöscht und der Link funktioniert nicht mehr.")}
        aside={error ? <p role="alert" className="text-destructive">{error}</p> : null}
      >
        <Button className={STATUS_ACTION_CLASS} disabled={busy} onClick={() => void backToDocs()}>
          {busy ? <Loader2 className="animate-spin" /> : <ArrowLeft />}
          {backLabel}
        </Button>
      </StatusPage>
    );
  }

  if (failed) {
    const props = { docId, kind: failed, status: failedStatus, login: `/login?next=${encodeURIComponent(docReaderPath(docId, selected))}`, backLabel, slackWorkspace, onRetry: () => {
      if (!publicDocs) trackProductEvent("waka_recovery_action_taken", { action: "retry", surface: "reader", failure_class: "doc_load" });
      setReload((n) => n + 1);
    } };
    // The isolated public-docs host strips cookies and redirects /api/auth/* cross-origin, so it never asks for a session.
    return publicDocs ? <DocFailure key={docId} {...props} session={null} /> : <DocFailureWithSession key={docId} {...props} />;
  }

  if (!doc) {
    return (
      <main className="flex h-dvh flex-col bg-background">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
          <Skeleton className="h-8 w-20" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-3 w-36" />
          </div>
        </div>
        <div className="mx-auto w-full max-w-[792px] flex-1 space-y-3 p-6 sm:p-10">
          <Skeleton className="h-7 w-2/5" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        <p role="status" className="sr-only">
          {tr("Loading doc…", "正在加载文档…", "Carregando documento…", "Dokument wird geladen …")}
        </p>
      </main>
    );
  }

  const shared = doc.visibility === "public", site = doc.kind === "site", signIn = hasSignIn(doc);
  const teamName = doc.organizationName;
  const frameSrc = `/p/${encodeURIComponent(docId)}/raw?${pinned}`;
  const attachmentCount = doc.attachmentsStatus === "available" ? doc.attachments?.length ?? 0 : 0;
  const copyLabel = copied
    ? tr("Copied", "已复制", "Copiado", "Kopiert")
    : selected && !(shared && publicOrigin)
      ? tr(`Copy v${selected} team link`, `复制 v${selected} 团队链接`, `Copiar link da equipe para v${selected}`, `Team-Link für v${selected} kopieren`)
      : tr("Copy link", "复制链接", "Copiar link", "Link kopieren");
  const htmlLabel = download.busy ? tr("Downloading…", "下载中…", "Baixando…", "Wird heruntergeladen …") : download.error ? tr("Retry download", "重试下载", "Tentar baixar novamente", "Download wiederholen") : tr("Download HTML", "下载 HTML", "Baixar HTML", "HTML herunterladen");
  const attachmentsLabel = tr(`Attachments (${attachmentCount})`, `附件（${attachmentCount}）`, `Anexos (${attachmentCount})`, `Anhänge (${attachmentCount})`);
  const shareLabel = shared ? tr("Public", "已公开", "Público", "Öffentlich") : tr("Share", "分享", "Compartilhar", "Teilen");
  const activeAttachmentError = attachmentError && attachmentError.key.startsWith(`${doc.version.number}/`) ? attachmentError.message : "";
  const alerts = [checkError, historyError ? tr("Version history could not load. Refresh to retry.", "历史版本加载失败，请刷新重试。", "Não foi possível carregar o histórico de versões. Atualize para tentar novamente.", "Der Versionsverlauf konnte nicht geladen werden. Laden Sie die Seite neu und versuchen Sie es erneut.") : "", download.error, pdf.error, activeAttachmentError, error && !action ? error : ""].filter(Boolean);

  // The snapshot renders its own attachment list; scroll the frame to it rather than duplicating it here.
  const showAttachments = () => frame.current?.contentWindow?.postMessage({ type: "waka:doc-show-attachments" }, "*");

  const attachmentItems = doc.version.sourceFormat === "html"
    ? doc.attachments?.map(({ name }) => (
      <DropdownMenuItem key={name} onClick={() => void downloadAttachment(name)}>
        <Paperclip /><span className="max-w-64 truncate">{name}</span>
      </DropdownMenuItem>
    ))
    : <DropdownMenuItem onClick={showAttachments}><Paperclip />{attachmentsLabel}</DropdownMenuItem>;
  const downloadItems = (
    <>
      {doc.live ? null : (
        <DropdownMenuItem disabled={download.busy} onClick={() => void download.download()}>
          {download.busy ? <Loader2 className="animate-spin" /> : <FileCode />}
          {htmlLabel}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem disabled={pdf.busy} onClick={() => void pdf.download()}>
        {pdf.busy ? <Loader2 className="animate-spin" /> : <FileDown />}
        {pdf.label}
      </DropdownMenuItem>
    </>
  );

  return (
    <main className="flex h-dvh flex-col bg-background">
      <header className="shrink-0 border-b border-border bg-card">
        <div className="flex h-14 items-center gap-2 px-2 md:gap-3 md:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 md:gap-3">
            {doc.member ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={backLabel}
                  className="shrink-0 font-normal text-muted-foreground hover:text-foreground max-md:size-8 max-md:px-0 md:-mr-1.5"
                  disabled={busy}
                  onClick={() => void backToDocs()}
                >
                  {busy ? <Loader2 className="animate-spin" /> : <ArrowLeft className="md:hidden" />}
                  <span className="hidden md:inline">{docsTitle}</span>
                </Button>
                <ChevronRight aria-hidden strokeWidth={1.7} className="hidden size-3.5 shrink-0 text-muted-foreground md:block" />
              </>
            ) : (
              <WakaMark className="ml-2 size-7 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-1.5">
                {teamName && !doc.member ? (
                  <>
                    <span className="hidden max-w-48 shrink-0 truncate text-sm text-muted-foreground md:inline">{teamName}</span>
                    <ChevronRight aria-hidden className="hidden size-3.5 shrink-0 text-subtle-foreground md:block" />
                  </>
                ) : null}
                <h1 title={doc.title} className="truncate text-sm leading-5 font-semibold text-foreground">
                  {doc.title}
                </h1>
              </div>
              <p className="flex min-w-0 items-center truncate text-xs leading-4 text-muted-foreground tabular-nums" title={localTimeZone()}>
                {doc.member ? (
                  <>
                    {shared ? <Globe aria-hidden className="mr-1 size-3 shrink-0 text-success" /> : doc.visibility === "specific" ? <Lock aria-hidden className="mr-1 size-3 shrink-0" /> : <Users aria-hidden className="mr-1 size-3 shrink-0" />}
                    <span className={shared ? "text-success" : undefined}>{doc.visibility === "specific" ? tr("Specific people", "仅指定人", "Pessoas específicas", "Bestimmte Personen") : shared ? tr("Public", "公开", "Público", "Öffentlich") : tr("Team only", "仅团队可见", "Somente a equipe", "Nur Team")}</span>
                  </>
                ) : null}
                <span className={cn("truncate whitespace-pre", showsData && "max-md:hidden")}>{`${doc.member ? " · " : ""}v${doc.version.number} · ${momentText(doc.version.createdAt, locale)}`}</span>
                {showsData ? (
                  <span role="status" className="truncate whitespace-pre"><span className={doc.member ? undefined : "max-md:hidden"}>{" · "}</span><DocDataStatus state={liveData.state} missing={dataMissing} /></span>
                ) : null}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1 md:gap-1.5">
            {signIn ? null : (
              <div className="hidden items-center gap-1.5 md:flex">
                <IconAction label={copyLabel} onClick={() => void copyLink()}>
                  {copied ? <Check /> : <Link2 />}
                </IconAction>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
                    {download.busy || pdf.busy ? <Loader2 className="animate-spin" /> : <Download />}
                    {tr("Download", "下载", "Baixar", "Herunterladen")}
                    <ChevronDown className="text-muted-foreground" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-52">
                    {downloadItems}
                    {attachmentCount ? (
                      <>
                        <DropdownMenuSeparator />
                        {attachmentItems}
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}

            {doc.canManage ? (
              <Button
                size="sm"
                variant={shared ? "outline" : "default"}
                aria-label={shareLabel}
                className={cn("md:ml-1 max-md:size-8 max-md:px-0", shared && "text-success hover:text-success")}
                onClick={() => setSharing(true)}
              >
                {shared ? <Globe /> : <Share2 />}
                <span className="hidden md:inline">{shareLabel}</span>
              </Button>
            ) : null}

            {doc.member || mobile ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={tr("More actions", "更多操作", "Mais ações", "Weitere Aktionen")} />}>
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                {mobile && !signIn ? (
                  <>
                  {downloadItems}
                  {attachmentCount ? attachmentItems : null}
                  <DropdownMenuItem onClick={() => void copyLink()}>
                    {copied ? <Check /> : <Link2 />}
                    {copyLabel}
                  </DropdownMenuItem>
                  {doc.member ? <DropdownMenuSeparator /> : null}
                  </>
                ) : null}
                {doc.member ? (
                  <DropdownMenuItem disabled={!history.length} onClick={() => setVersions(true)}>
                    <History />
                    {tr("Version history", "版本历史", "Histórico de versões", "Versionsverlauf")}
                  </DropdownMenuItem>
                ) : null}
                {doc.canManage ? (
                  <>
                    <DropdownMenuItem onClick={() => setEditing(true)}>
                      <Bot />
                      {tr("Edit with Setall", "让 Setall 修改", "Editar com a Setall", "Mit Setall bearbeiten")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => open("rename")}>
                      <Pencil />
                      {site ? tr("Rename site", "修改标题", "Renomear site", "Website umbenennen") : tr("Rename doc", "修改标题", "Renomear documento", "Dokument umbenennen")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => open("delete")}>
                      <Trash2 />
                      {site ? tr("Delete site", "删除站点", "Excluir site", "Website löschen") : tr("Delete doc", "删除文档", "Excluir documento", "Dokument löschen")}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            ) : null}
          </div>
        </div>

        {selected ? (
          <div className={`${BAND} bg-muted/50`}>
            <History className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 text-foreground max-sm:basis-4/5">
              {signIn ? tr(`Viewing v${selected}. The live site runs v${doc.currentVersion}.`, `正在查看 v${selected}，线上站点运行的是 v${doc.currentVersion}。`, `Visualizando v${selected}. O site no ar usa a v${doc.currentVersion}.`, `Sie sehen v${selected}. Die aktive Website nutzt v${doc.currentVersion}.`)
                : tr(`Viewing v${selected}. The latest is v${doc.currentVersion}.`, `正在查看 v${selected}，最新是 v${doc.currentVersion}。`, `Visualizando v${selected}. A mais recente é v${doc.currentVersion}.`, `Sie sehen v${selected}. Die neueste Version ist v${doc.currentVersion}.`)}
              {doc.live && !latestShown ? " " + tr("Live data shows only in the latest version.", "实时数据只在最新版显示。", "Os dados ao vivo aparecem só na versão mais recente.", "Live-Daten erscheinen nur in der neuesten Version.") : null}
            </span>
            {doc.canManage && doc.version.number !== doc.currentVersion ? (
              <Button size="sm" variant="outline" onClick={() => open("restore")}>
                {tr("Restore this version", "恢复此版本", "Restaurar esta versão", "Diese Version wiederherstellen")}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" className="text-primary hover:text-primary" onClick={() => selectVersion()}>
              {tr("Back to latest", "回到最新版", "Voltar à mais recente", "Zurück zur neuesten Version")}
            </Button>
          </div>
        ) : null}

        {newVersion ? (
          <div role="status" className={`${BAND} bg-primary/5`}>
            <span className="min-w-0 flex-1 text-foreground">
              {tr(`Version ${newVersion} was published.`, `新版本 v${newVersion} 已发布。`, `A versão ${newVersion} foi publicada.`, `Version ${newVersion} wurde veröffentlicht.`)}
            </span>
            <Button
              size="sm"
              onClick={() => {
                setNewVersion(undefined);
                if (selected) selectVersion();
                else setReload((n) => n + 1);
              }}
            >
              {tr("Show latest", "查看最新版", "Ver a mais recente", "Neueste anzeigen")}
            </Button>
          </div>
        ) : null}

        {doc.attachmentsStatus === "unavailable" && !signIn ? (
          <div role="alert" className={`${BAND} text-destructive`}>
            <span className="flex min-w-0 flex-1 items-start gap-2">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {attachmentsUnavailableText}
            </span>
            <Button size="sm" variant="outline" onClick={() => {
              if (!publicDocs) trackProductEvent("waka_recovery_action_taken", { action: "retry", failure_class: "attachment_list", surface: "reader", org_id: doc.organizationId });
              setReload(n => n + 1);
            }}>
              {tr("Retry", "重试", "Tentar novamente", "Erneut versuchen")}
            </Button>
          </div>
        ) : null}

        {alerts.length || notice ? (
          <div className={`${BAND} flex-col items-start gap-y-1`}>
            {alerts.map((message, index) => (
              <p key={index} role="alert" className="flex items-start gap-2 text-destructive">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {message}
              </p>
            ))}
            {notice ? (
              <p role="status" className="flex items-start gap-2 text-success">
                <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {notice}
              </p>
            ) : null}
          </div>
        ) : null}
      </header>

      {signIn ? (
        <SignInSite
          docId={doc.id}
          organizationId={doc.organizationId}
          currentVersion={doc.currentVersion}
          title={doc.title}
          url={doc.siteUrl}
          preview={doc.canManage ? doc.sitePreview : null}
          copied={copied}
          onCopy={() => void copyLink()}
          onPreviewChanged={(message) => {
            setNotice(message);
            setReload((n) => n + 1);
          }}
        />
      ) : (
        // Live data must not leave the page, so it cannot open windows or start downloads. Links ask first.
        <iframe sandbox={doc.live ? "allow-scripts" : "allow-downloads allow-scripts allow-popups allow-popups-to-escape-sandbox"} ref={frame} key={frameSrc} title={doc.title} src={frameSrc} className="block min-h-0 w-full flex-1 border-0 bg-background" />
      )}

      {doc.member ? (
        <Dialog open={versions} onOpenChange={setVersions}>
          <DialogContent className="sm:max-w-[440px]">
            <DialogHeader className="pr-8">
              <DialogTitle>{tr("Version history", "版本历史", "Histórico de versões", "Versionsverlauf")}</DialogTitle>
            </DialogHeader>
            <ul className="-mx-2 max-h-80 overflow-y-auto">
              {history.map((item) => {
                const current = item.number === doc.version.number;
                return (
                  <li key={item.number}>
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      className={cn("flex w-full items-center gap-3 px-2 py-2 text-left text-[13px] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring", current && "bg-muted")}
                      onClick={() => {
                        setVersions(false);
                        selectVersion(item.number === doc.currentVersion ? undefined : item.number);
                      }}
                    >
                      <span className="w-10 shrink-0 font-medium text-foreground tabular-nums">v{item.number}</span>{" "}
                      <span className="min-w-0 flex-1 truncate text-muted-foreground tabular-nums">
                        {`${momentText(item.createdAt, locale)} · ${item.publisherName || tr("Deleted user", "已删除用户", "Usuário excluído", "Gelöschter Nutzer")}`}
                      </span>{" "}
                      {item.number === doc.currentVersion ? <span className="shrink-0 text-xs text-primary">{tr("Latest", "最新", "Mais recente", "Neueste")}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </DialogContent>
        </Dialog>
      ) : null}
      {link ? <DocLinkDialog href={link} onClose={() => setLink(null)} /> : null}
      {doc.canManage && editing ? <DocEditInstructionDialog id={docId} title={doc.title} signIn={signIn} onClose={() => setEditing(false)} /> : null}
      {doc.canManage && doc.organizationId ? (
        <DocShareDialog
          customDomains={customDomains}
          siteCustomDomains={siteCustomDomains}
          publicOrigin={publicOrigin}
          doc={{ ...doc, organizationId: doc.organizationId }}
          open={sharing}
          onOpenChange={setSharing}
          onSaved={(visibility, sharedMembers) => setDoc((current) => (current ? { ...current, visibility, sharedMembers } : null))}
        />
      ) : null}
      {action && doc.organizationId ? (
        <DocManageDialog
          doc={{ ...doc, organizationId: doc.organizationId }}
          action={action}
          onClose={() => setAction(null)}
          onSaved={() => {
            setAction(null);
            if (action === "delete") {
              setDeleted(true);
              return;
            }
            if (action === "restore") selectVersion();
            setNotice(action === "rename" ? tr("Title saved.", "标题已保存。", "Título salvo.", "Titel gespeichert.") : tr("Version restored as a new publication.", "已恢复为新版本。", "Versão restaurada como uma nova publicação.", "Version als neue Veröffentlichung wiederhergestellt."));
            setReload((n) => n + 1);
          }}
        />
      ) : null}
    </main>
  );
}

/** What the reader shows for a site with sign-in, whichever version is selected: the address always runs the latest. */
function SignInSite({ docId, organizationId, currentVersion, title, url, preview, copied, onCopy, onPreviewChanged }: {
  docId: string; organizationId?: string; currentVersion: number; title: string; url?: string | null;
  preview?: SitePreviewInfo | null; copied: boolean; onCopy: () => void; onPreviewChanged: (message: string) => void;
}) {
  const { tr } = useDocsText();
  const [busy, setBusy] = useState<"promote" | "discard" | null>(null);
  const [error, setError] = useState("");
  const outdated = Boolean(preview && preview.baseVersion !== currentVersion);

  async function promote() {
    if (!organizationId || !preview || busy) return;
    setBusy("promote");
    setError("");
    try {
      const response = await fetch(`/api/orgs/${encodeURIComponent(organizationId)}/docs/${encodeURIComponent(docId)}/preview`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: currentVersion, sourceSha256: preview.sourceSha256 }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string; message?: string } | null;
        setError(body?.error === "version_conflict"
          ? tr("A newer version was published. Refresh and preview again.", "站点已有更新版本，请刷新后重新生成预览。", "Uma versão mais recente foi publicada. Atualize e gere a prévia novamente.", "Eine neuere Version wurde veröffentlicht. Bitte aktualisieren und eine neue Vorschau erstellen.")
          : body?.message || tr("Could not publish the preview. Please try again.", "发布预览失败，请重试。", "Não foi possível publicar a prévia. Tente novamente.", "Vorschau konnte nicht veröffentlicht werden. Bitte erneut versuchen."));
        return;
      }
      onPreviewChanged(tr("Preview published to the live site.", "预览已正式发布上线。", "Prévia publicada no site ao vivo.", "Vorschau wurde live geschaltet."));
    } catch {
      setError(tr("Could not publish the preview. Please try again.", "发布预览失败，请重试。", "Não foi possível publicar a prévia. Tente novamente.", "Vorschau konnte nicht veröffentlicht werden. Bitte erneut versuchen."));
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    if (!organizationId || busy) return;
    setBusy("discard");
    setError("");
    try {
      const response = await fetch(`/api/orgs/${encodeURIComponent(organizationId)}/docs/${encodeURIComponent(docId)}/preview`, {
        method: "DELETE",
      });
      if (!response.ok) {
        setError(tr("Could not discard the preview. Please try again.", "放弃预览失败，请重试。", "Não foi possível descartar a prévia. Tente novamente.", "Vorschau konnte nicht verworfen werden. Bitte erneut versuchen."));
        return;
      }
      onPreviewChanged(tr("Preview discarded. Live site unchanged.", "已放弃预览，正式站点保持不变。", "Prévia descartada. O site ao vivo não foi alterado.", "Vorschau verworfen. Die Live-Site bleibt unverändert."));
    } catch {
      setError(tr("Could not discard the preview. Please try again.", "放弃预览失败，请重试。", "Não foi possível descartar a prévia. Tente novamente.", "Vorschau konnte nicht verworfen werden. Bitte erneut versuchen."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto p-4">
      <div className="m-auto w-full max-w-[480px] space-y-4">
        <section className="space-y-5 rounded-xl border border-border bg-card p-6">
          <div className="space-y-1.5">
            <h2 className="text-lg leading-snug font-semibold break-words text-foreground">{title}</h2>
            <p className="text-sm text-muted-foreground">{tr("People sign in with their email to use this site.", "访问者使用邮箱登录后即可使用此站点。", "As pessoas entram com o e-mail para usar este site.", "Personen melden sich mit ihrer E-Mail-Adresse an, um diese Website zu nutzen.")}</p>
          </div>
          {url ? (
            <>
              <a href={url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ className: "max-sm:w-full" })}>
                <ExternalLink />
                {tr("Open site", "打开站点", "Abrir site", "Website öffnen")}
              </a>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  aria-label={tr("Site address", "站点地址", "Endereço do site", "Website-Adresse")}
                  value={url}
                  onFocus={(event) => event.target.select()}
                  className="min-w-0 flex-1 bg-muted/40 font-mono text-[12px] text-muted-foreground"
                />
                <Button variant="outline" className="shrink-0" onClick={onCopy}>
                  {copied ? <Check /> : <Copy />}
                  {copied ? tr("Copied", "已复制", "Copiado", "Kopiert") : tr("Copy link", "复制链接", "Copiar link", "Link kopieren")}
                </Button>
              </div>
            </>
          ) : null}
        </section>

        {preview ? (
          <section className="space-y-4 rounded-xl border border-amber-300/70 bg-amber-50/40 p-5 dark:border-amber-700/60 dark:bg-amber-950/20">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  {outdated
                    ? tr("Outdated preview", "预览已过期", "Prévia desatualizada", "Veraltete Vorschau")
                    : tr("Preview ready", "预览已就绪", "Prévia pronta", "Vorschau bereit")}
                </h3>
                <span className="text-xs text-muted-foreground tabular-nums">v{preview.baseVersion}</span>
              </div>
              {preview.title && preview.title !== title ? (
                <p className="text-xs font-medium text-foreground">{`${title} → ${preview.title}`}</p>
              ) : null}
              <p className="text-sm text-foreground">{preview.changes}</p>
              <p className="text-xs text-muted-foreground">
                {tr(
                  "Only the creator and team admins can open this preview. It uses a separate database so live data stays untouched.",
                  "仅创建者和团队管理员可打开预览。预览使用独立数据库，不会影响正式站和客户数据。",
                  "Somente o criador e os admins da equipe podem abrir esta prévia. Ela usa um banco de dados separado para manter os dados reais intactos.",
                  "Nur Ersteller und Team-Admins können diese Vorschau öffnen. Sie nutzt eine getrennte Datenbank, sodass Live-Daten unberührt bleiben.",
                )}
              </p>
            </div>
            {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
              <a href={preview.previewUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "outline", size: "sm" })}>
                <ExternalLink />
                {tr("Open preview", "打开预览", "Abrir prévia", "Vorschau öffnen")}
              </a>
              {!outdated ? (
                <Button size="sm" disabled={busy !== null} onClick={() => void promote()}>
                  {busy === "promote" ? <Loader2 className="animate-spin" /> : null}
                  {tr("Publish to live", "发布上线", "Publicar no ar", "Live schalten")}
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void discard()}>
                {busy === "discard" ? <Loader2 className="animate-spin" /> : null}
                {tr("Discard preview", "放弃预览", "Descartar prévia", "Verwerfen")}
              </Button>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

/** Quiet toolbar action: icon only, with the full action as its accessible name and tooltip. */
function IconAction({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} onClick={onClick} />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

type FailureProps = { docId: string; kind: "access" | "error"; status: number | null; login: string; backLabel: string; slackWorkspace: string | null; onRetry: () => void };
type SessionUser = { id: string; name: string; email: string };

/** Reads the session only once a load has failed, so a doc that opens never asks for one. */
function DocFailureWithSession(props: FailureProps) {
  const { data } = authClient.useSession();
  return <DocFailure {...props} session={data?.user ?? null} />;
}

/** The reader's full-page failure: no access (401/403/404, one message either way unless their Slack workspace has the Doc) or a load error with Retry. */
function DocFailure({ docId, kind, status, login, backLabel, slackWorkspace, onRetry, session }: FailureProps & { session: SessionUser | null }) {
  const { tr, locale } = useDocsText();
  const copy = DOC_ACCESS_COPY[locale];
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState<"sending" | "sent" | null>(null);
  const [error, setError] = useState("");
  // A channel placeholder email shows as "", so fall back to the name, then to a generic label.
  const label = session ? visibleEmail(session.email) || session.name || tr("your current account", "当前账号", "sua conta atual", "Ihr aktuelles Konto") : "";
  const account = session ? (
    <span className="flex min-w-0 items-center gap-2 text-[13px] text-muted-foreground">
      <PersonAvatar id={session.id} label={label} className="size-6 text-[11px]" />
      <span className="truncate max-sm:hidden">{label}</span>
    </span>
  ) : null;

  async function switchAccount(withSlack = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await authClient.signOut();
    if (result.error) {
      setError(tr("Could not sign out. Please retry.", "退出登录失败，请重试。", "Não foi possível sair. Tente novamente.", "Abmelden fehlgeschlagen. Bitte versuchen Sie es erneut."));
      setBusy(false);
      return;
    }
    if (withSlack) {
      signInStarted("slack");
      // The server opens the Slack workspace this Doc's team is connected to. If Slack cannot start, the sign-in page can.
      const started = await authClient.signIn.social({ provider: "slack", callbackURL: login, errorCallbackURL: `${login}&via=slack` }).catch((error: unknown) => ({ error }));
      if (!started.error) return;
      signInFailed("slack", "submit", started.error);
    }
    window.location.assign(login);
  }

  /** The answer is the same for every Doc ID, so this page never says whether the Doc exists. */
  async function requestAccess() {
    if (request) return;
    setRequest("sending");
    setError("");
    trackProductEvent("waka_doc_access_requested", { surface: "reader" });
    const status = await fetch("/eve/v1/doc-access/request", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ docId }),
    }).then((response) => response.status, () => 0);
    if (status === 401) return window.location.assign(login);
    setRequest(status === 202 ? "sent" : null);
    if (status !== 202) setError(copy.notSent);
  }

  if (kind === "error") {
    return (
      <StatusPage
        headerEnd={account}
        illustration={<DocStatusIllustration tone="muted" badge={<CloudOff />} />}
        title={tr("Couldn't load this doc", "文档加载失败", "Não foi possível carregar o documento", "Dokument konnte nicht geladen werden")}
        description={tr("The network or the service had a problem. The doc itself is not affected.", "网络或服务暂时出了问题，文档本身没有受影响。", "A rede ou o serviço teve um problema. O documento não foi afetado.", "Das Netzwerk oder der Dienst hatte ein Problem. Das Dokument selbst ist nicht betroffen.")}
        aside={status ? <span className="font-mono text-xs">{tr(`Error ${status}`, `错误 ${status}`, `Erro ${status}`, `Fehler ${status}`)}</span> : null}
      >
        <Button className={STATUS_ACTION_CLASS} onClick={onRetry}>
          <RotateCw />
          {tr("Retry", "重试", "Tentar novamente", "Erneut versuchen")}
        </Button>
      </StatusPage>
    );
  }

  return (
    <StatusPage
      headerEnd={account}
      illustration={<DocStatusIllustration tone="primary" badge={<Lock />} />}
      title={tr("This doc can't be opened", "无法打开这份文档", "Este documento não pode ser aberto", "Dieses Dokument lässt sich nicht öffnen")}
      description={
        session && slackWorkspace ? (
          <>
            {tr("It belongs to the team in the Slack workspace ", "这份文档在 Slack 工作区「", "Ele pertence à equipe do workspace do Slack ", "Es gehört zum Team im Slack-Workspace ")}
            <span className="font-medium text-foreground">{slackWorkspace}</span>
            {tr(", and you are signed in to a different team. Sign in to that workspace with Slack to open it.", "」的团队里，你现在登录的是另一个团队。用 Slack 进入这个工作区就能打开。", ", e você entrou em outra equipe. Entre nesse workspace com o Slack para abri-lo.", ", und Sie sind bei einem anderen Team angemeldet. Melden Sie sich mit Slack in diesem Workspace an, um es zu öffnen.")}
          </>
        ) : session ? (
          <>
            {tr("It may have been deleted, or ", "文档可能已经删除，或者 ", "Ele pode ter sido excluído, ou ", "Es wurde möglicherweise gelöscht, oder ")}
            <span className="font-medium text-foreground">{label}</span>
            {tr(" doesn't have access.", " 没有访问权限。", " não tem acesso.", " hat keinen Zugriff.")}
          </>
        ) : (
          tr("It may have been deleted, or you need to sign in with an account that has access.", "文档可能已经删除，或者需要用有权限的账号登录。", "Ele pode ter sido excluído, ou você precisa entrar com uma conta que tenha acesso.", "Es wurde möglicherweise gelöscht, oder Sie müssen sich mit einem Konto anmelden, das Zugriff hat.")
        )
      }
      aside={error ? <p role="alert" className="text-destructive">{error}</p>
        : request === "sent" ? <AnswerNote focus className="max-w-[460px]">{copy.sent}</AnswerNote> : null}
    >
      {session ? (
        <>
          {slackWorkspace ? (
            <Button className={cn(STATUS_ACTION_CLASS, "max-w-full")} disabled={busy} onClick={() => void switchAccount(true)}>
              <ChannelLogo id="slack" className="size-5" />
              <span className="truncate">{tr(`Open ${slackWorkspace}`, `进入 ${slackWorkspace}`, `Abrir ${slackWorkspace}`, `${slackWorkspace} öffnen`)}</span>
            </Button>
          ) : request === "sent" ? null : (
            <Button className={STATUS_ACTION_CLASS} disabled={busy || request !== null} focusableWhenDisabled onClick={() => void requestAccess()}>
              {request ? <Loader2 className="animate-spin" /> : null}
              {copy.request}
            </Button>
          )}
          <Link className={buttonVariants({ variant: "outline", className: STATUS_ACTION_CLASS })} href="/pages">
            <ArrowLeft />
            {backLabel}
          </Link>
          <Button variant="outline" className={STATUS_ACTION_CLASS} disabled={busy} onClick={() => void switchAccount()}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {tr("Use another account", "换个账号登录", "Usar outra conta", "Anderes Konto verwenden")}
          </Button>
        </>
      ) : (
        <>
          <Link className={buttonVariants({ className: STATUS_ACTION_CLASS })} href={login}>
            {tr("Sign in", "登录", "Entrar", "Anmelden")}
          </Link>
          <Link className={buttonVariants({ variant: "outline", className: STATUS_ACTION_CLASS })} href="/">
            {tr("Go to homepage", "回到首页", "Ir para a página inicial", "Zur Startseite")}
          </Link>
        </>
      )}
    </StatusPage>
  );
}
