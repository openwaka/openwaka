"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { ArrowUpRight, Check, Copy, Download, File, FileArchive, FileCode, FileSpreadsheet, FileText, Maximize2, Presentation, X, type LucideIcon } from "lucide-react";
import { isValidElement, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import {
  CodeBlock, CodeBlockCopyButton, CodeBlockDownloadButton, defaultComponents, extractTableDataFromElement, StreamdownContext, tableDataToCSV, tableDataToMarkdown, useIsCodeFenceIncomplete,
  type StreamdownTranslations,
} from "streamdown";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { WakaDocIcon } from "@/components/waka-doc-icon";
import { copiedReply, copiedTable, type Copied } from "@/lib/chat-copy";
import { linkDoubt } from "@/lib/chat-links";
import { DICTIONARY, useOptionalLocale, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Copy for parts of a reply, which also render outside the console's locale provider (tests, shared pages). */
function useReplyCopy() {
  const locale = useOptionalLocale();
  const dict: Record<string, string> = DICTIONARY[locale] ?? DICTIONARY.en;
  return (key: TranslationKey, values: Record<string, string> = {}) =>
    Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), dict[key] ?? DICTIONARY.en[key]);
}

type FileKind = { label?: string; labelKey?: TranslationKey; tone: string; Icon: LucideIcon };

const SHEET: FileKind = { tone: "bg-success/10 text-success", Icon: FileSpreadsheet };
const FILE_KINDS: Record<string, FileKind> = {
  csv: { ...SHEET, label: "CSV" },
  tsv: { ...SHEET, label: "TSV" },
  xlsx: { ...SHEET, label: "Excel" },
  xls: { ...SHEET, label: "Excel" },
  pdf: { label: "PDF", tone: "bg-destructive/10 text-destructive", Icon: FileText },
  docx: { label: "Word", tone: "bg-primary/10 text-primary", Icon: FileText },
  doc: { label: "Word", tone: "bg-primary/10 text-primary", Icon: FileText },
  pptx: { label: "PowerPoint", tone: "bg-warning-bg text-warning", Icon: Presentation },
  ppt: { label: "PowerPoint", tone: "bg-warning-bg text-warning", Icon: Presentation },
  zip: { label: "ZIP", tone: "bg-muted text-muted-foreground", Icon: FileArchive },
  md: { label: "Markdown", tone: "bg-muted text-muted-foreground", Icon: FileText },
  txt: { labelKey: "chatFileText", tone: "bg-muted text-muted-foreground", Icon: FileText },
  json: { label: "JSON", tone: "bg-muted text-muted-foreground", Icon: FileCode },
  html: { label: "HTML", tone: "bg-muted text-muted-foreground", Icon: FileCode },
  svg: { label: "SVG", tone: "bg-muted text-muted-foreground", Icon: FileCode },
};

const CARD = "my-1 flex w-full max-w-sm items-center gap-3 rounded-xl border border-border bg-card py-2.5 pr-2.5 pl-3 not-italic";
const TILE = "flex size-10 shrink-0 items-center justify-center rounded-md";
const COPY_BUTTON = "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A file Waka sent that the page cannot show inline: one download link with a type tile, the name and the type. */
export function ChatFileCard({ href, filename, ext }: { href: string; filename: string; ext: string }) {
  const t = useReplyCopy();
  const kind = FILE_KINDS[ext];
  const label = kind?.label ?? (kind?.labelKey ? t(kind.labelKey) : ext ? ext.toUpperCase() : t("chatFileGeneric"));
  const { tone, Icon } = chatFileKind(ext);
  return (
    <a className={cn(CARD, "group transition-colors hover:border-input-hover")} onClick={() => trackProductEvent("waka_result_action", { action: "download", object_kind: "file", surface: "chat", evidence: "requested" })} data-chat-card="file" download={filename} href={href} title={filename}>
      <span aria-hidden className={cn(TILE, tone)}>
        <Icon className="size-5" strokeWidth={1.7} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm leading-5 font-medium text-foreground">{filename}</span>
        <span className="text-xs leading-5 text-muted-foreground">{label}</span>
      </span>
      <Download aria-hidden className="mr-1.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
    </a>
  );
}

/** The type tile's colours and icon for a file extension; also used by the conversation's file list. */
function chatFileKind(ext: string): { tone: string; Icon: LucideIcon } {
  const kind = FILE_KINDS[ext];
  return { tone: kind?.tone ?? "bg-muted text-muted-foreground", Icon: kind?.Icon ?? File };
}

/** A Waka Doc: its title as the reply named it, opening the reader in a new tab. */
export function ChatDocCard({ href, children }: { href: string; children?: ReactNode }) {
  const t = useReplyCopy();
  return (
    <a className={cn(CARD, "group transition-colors hover:border-input-hover")} data-chat-card="doc" href={href} rel="noopener" target="_blank">
      <span aria-hidden className={cn(TILE, "bg-primary/10 text-primary")}>
        <WakaDocIcon className="size-5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm leading-5 font-medium text-foreground">{children}</span>
        <span className="text-xs leading-5 text-muted-foreground">{t("chatDocCard")}</span>
      </span>
      <ArrowUpRight aria-hidden className="mr-1.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
    </a>
  );
}

/**
 * A Doc or file linked inside the text of a reply: the link with the icon its card carries, so it reads as a file.
 * It opens or downloads the same way as the card at the end of the reply.
 */
export function ChatFileLink({ href, kind, ext = "", filename, className, children }: {
  href: string;
  kind: "doc" | "file";
  ext?: string;
  filename?: string;
  className?: string;
  children?: ReactNode;
}) {
  const Icon = kind === "file" ? chatFileKind(ext).Icon : null;
  return (
    <a
      className={cn("chat-file-link wrap-anywhere text-primary underline", className)}
      onClick={kind === "file" ? () => trackProductEvent("waka_result_action", { action: "download", object_kind: "file", surface: "chat", evidence: "requested" }) : undefined}
      data-chat-link={kind}
      data-streamdown="link"
      href={href}
      {...(kind === "doc" ? { rel: "noopener", target: "_blank" } : { download: filename ?? true })}
    >
      {Icon ? <Icon aria-hidden className="chat-file-link-icon" strokeWidth={1.8} /> : <WakaDocIcon className="chat-file-link-icon" />}
      {children}
    </a>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Mail and documents take the HTML with its bold words and tables, everything else the plain words. */
async function copyBoth({ text, html }: Copied): Promise<boolean> {
  try {
    const parts = { "text/plain": text, "text/html": html };
    await navigator.clipboard.write([new ClipboardItem(Object.fromEntries(Object.entries(parts).map(([type, part]) => [type, new Blob([part], { type })])))]);
    return true;
  } catch {
    return copyText(text);
  }
}

/** Copies, and says for a moment that it did. */
function useCopied(copy: () => Promise<boolean>) {
  const t = useReplyCopy();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return { copied, copy: async () => {
    if (await copy()) setCopied(true);
    else toast.error(t("chatCopyFailed"));
  } };
}

/** The words of a link and where it leads. Most open at once, in a tab of their own. Of a doubtful one the member sees the whole address first. */
export function ChatLink({ href, words, className, children }: { href: string; words: string; className?: string; children?: ReactNode }) {
  const t = useReplyCopy();
  const [open, setOpen] = useState(false);
  const doubt = linkDoubt(href, words);
  const look = cn("wrap-anywhere font-medium text-primary underline", className);
  if (!doubt) return <a className={look} data-streamdown="link" href={href} rel="noreferrer" target="_blank" title={href}>{children}</a>;
  return (
    <>
      <button className={cn("appearance-none text-left", look)} data-streamdown="link" onClick={() => setOpen(true)} title={href} type="button">{children}</button>
      <AlertDialog onOpenChange={setOpen} open={open}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("chatLinkTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {doubt.reason === "elsewhere" ? t("chatLinkElsewhere", { named: doubt.named, host: doubt.host }) : t("chatLinkCarries", { host: doubt.host })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="max-h-40 overflow-y-auto rounded-lg bg-muted p-3 font-mono text-xs break-all text-foreground">{href}</p>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { window.open(href, "_blank", "noopener,noreferrer"); setOpen(false); }}>{t("chatLinkOpen")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const DefaultCode = defaultComponents.code;

/** A block of code with its two buttons in the order they have everywhere: copy first. Code in a sentence and diagrams stay as they are. */
export function ChatCode({ node, className, children, ...props }: ComponentProps<typeof DefaultCode>) {
  const unfinished = useIsCodeFenceIncomplete();
  const language = /language-(\S+)/.exec(className ?? "")?.[1] ?? "";
  const code = isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
  if (!("data-block" in props) || language === "mermaid" || typeof code !== "string") return <DefaultCode className={className} node={node} {...props}>{children}</DefaultCode>;
  return (
    <CodeBlock className={className} code={code} isIncomplete={unfinished} language={language}>
      <CodeBlockCopyButton />
      <CodeBlockDownloadButton code={code} language={language} />
    </CodeBlock>
  );
}

function save(name: string, type: string, text: string) {
  const link = document.createElement("a"), url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(link, { href: url, download: name });
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** A table with what one does with it above: copy it, save it as a file, and see it on the whole screen. */
export function ChatTable({ children }: ComponentProps<typeof defaultComponents.table>) {
  const t = useReplyCopy();
  const { isAnimating } = useContext(StreamdownContext);
  const [full, setFull] = useState(false);
  const table = <table className="w-full divide-y divide-border" data-streamdown="table">{children}</table>;
  return (
    <div className="flex flex-col" data-streamdown="table-wrapper">
      <div className="flex justify-end gap-0.5">
        <TableActions disabled={isAnimating} />
        <button aria-label={t("chatTableFull")} className={COPY_BUTTON} disabled={isAnimating} onClick={() => setFull(true)} title={t("chatTableFull")} type="button"><Maximize2 aria-hidden className="size-4" /></button>
      </div>
      <div className="border border-border">{table}</div>
      <Dialog onOpenChange={setFull} open={full}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(80rem,calc(100%-2rem))]" data-streamdown="table-wrapper" showCloseButton={false}>
          <DialogHeader className="h-12 flex-row items-center justify-between gap-3 pr-2.5 pl-4">
            <DialogTitle className="text-base">{t("chatTableTitle")}</DialogTitle>
            <div className="flex gap-0.5">
              <TableActions />
              <DialogClose aria-label={t("chatFullExit")} className={COPY_BUTTON} title={t("chatFullExit")}><X aria-hidden className="size-4" /></DialogClose>
            </div>
          </DialogHeader>
          <div className="min-h-0 overflow-auto border-t border-border">{table}</div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TableActions({ disabled = false }: { disabled?: boolean }) {
  const t = useReplyCopy();
  const button = useRef<HTMLButtonElement>(null);
  const read = () => {
    const table = button.current?.closest("[data-streamdown=table-wrapper]")?.querySelector("table");
    return table ? extractTableDataFromElement(table) : null;
  };
  const { copied, copy } = useCopied(async () => {
    const data = read();
    return !!data && copyBoth(copiedTable(data));
  });
  const download = (kind: "csv" | "md") => {
    const data = read();
    if (!data) return;
    // Excel takes a file without this mark for another encoding and shows no Chinese.
    if (kind === "csv") save("table.csv", "text/csv;charset=utf-8", `\ufeff${tableDataToCSV(data)}`);
    else save("table.md", "text/markdown;charset=utf-8", tableDataToMarkdown(data));
  };
  const label = t(copied ? "chatCopied" : "chatTableCopy");
  return (
    <>
      <button aria-label={label} className={COPY_BUTTON} disabled={disabled} onClick={() => void copy()} ref={button} title={label} type="button">
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
      <span aria-live="polite" className="sr-only">{copied ? label : ""}</span>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={t("chatTableDownload")} className={cn(COPY_BUTTON, "data-popup-open:bg-muted data-popup-open:text-foreground")} disabled={disabled} title={t("chatTableDownload")}>
          <Download aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onClick={() => download("csv")}>CSV</DropdownMenuItem>
          <DropdownMenuItem onClick={() => download("md")}>Markdown</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** What Streamdown says itself, on code, images and diagrams. */
export function useReplyLabels(): Partial<StreamdownTranslations> {
  const t = useReplyCopy();
  return {
    copied: t("chatCopied"), copyCode: t("chatCodeCopy"), downloadFile: t("chatCodeDownload"), downloadImage: t("chatImageDownload"), imageNotAvailable: t("chatImageMissing"),
    downloadDiagram: t("chatDiagramDownload"), errorMermaid: t("chatDiagramFailed"), mermaidAriaLabel: t("chatDiagram"),
    viewFullscreen: t("chatTableFull"), exitFullscreen: t("chatFullExit"), zoomIn: t("chatZoomIn"), zoomOut: t("chatZoomOut"), resetView: t("chatZoomReset"),
  };
}

/** An email address in a reply reads as text. Clicking copies it; nothing opens a mail app. */
export function ChatEmail({ address, children }: { address: string; children?: ReactNode }) {
  const t = useReplyCopy();
  return (
    <button
      aria-label={t("chatCopyEmail", { email: address })}
      className="chat-email"
      data-streamdown="email"
      onClick={async () => {
        if (await copyText(address)) toast.success(t("chatCopied"));
        else toast.error(t("chatCopyFailed"));
      }}
      title={t("chatCopyEmail", { email: address })}
      type="button"
    >
      {children}
    </button>
  );
}

/** The address of a `mailto:` link, or null for anything else. */
export function mailtoAddress(href: string | undefined): string | null {
  if (!href?.toLowerCase().startsWith("mailto:")) return null;
  try {
    const address = decodeURIComponent(href.slice(7).split("?")[0]!).trim();
    return address.includes("@") ? address : null;
  } catch {
    return null;
  }
}

/** Copies a whole reply as it reads, or the member's own message. The icon turns into a check for a moment. */
export function ChatCopy({ text, own = false, className }: { text: string; own?: boolean; className?: string }) {
  const t = useReplyCopy();
  const { copied, copy } = useCopied(async () => {
    if (own) return copyText(text);
    const done = await copyBoth(copiedReply(text, window.location.origin));
    trackProductEvent("waka_result_action", { action: "copy", object_kind: "reply", surface: "chat", evidence: "clipboard", outcome: done ? "success" : "failure" });
    return done;
  });
  const label = t(copied ? "chatCopied" : "chatCopyReply");
  return (
    <div className={cn("flex items-center", className)}>
      <button
        aria-label={label}
        className={COPY_BUTTON}
        onClick={() => void copy()}
        title={label}
        type="button"
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
      <span aria-live="polite" className="sr-only">{copied ? label : ""}</span>
    </div>
  );
}
