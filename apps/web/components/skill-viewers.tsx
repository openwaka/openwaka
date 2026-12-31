"use client";

import * as React from "react";
import { Check, ChevronDown, ChevronRight, Code, Copy, WrapText } from "lucide-react";
import { Highlight, type PrismTheme } from "prism-react-renderer";
import { cn } from "cn";

import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/lib/i18n";
import { countLines, formatBytes, highlightLanguage, languageLabel, textLines } from "@/lib/skills-model";
import { useCopy } from "@/lib/use-copy";

/** Expand a reviewed package file as source, including Markdown frontmatter and comments. */
export function SkillReviewFile({ file, notText, initial = false, badge }: {
  file: { path: string; size: number; text: string | null }; notText: string; initial?: boolean; badge?: string;
}) {
  const [open, setOpen] = React.useState(initial && file.text !== null);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-2sm outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11">
        <Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 font-mono break-all">{file.path}</span>
        {badge ? <span className="shrink-0 text-xs font-medium">{badge}</span> : null}
        <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{formatBytes(file.size)}</span>
      </button>
      {open ? <div className="border-t border-border">{file.text === null ? <p className="px-3 py-2 text-sm text-muted-foreground">{notText}</p> : <CodeBody path={file.path} text={file.text} wrap />}</div> : null}
    </div>
  );
}

/** A Markdown file as a reading column; `lead` (a skill's description) comes first, above a rule. */
export function MarkdownArticle({ lead, source }: { lead?: string; source: string }) {
  return (
    <article className="mx-auto w-full max-w-[760px] px-4 pt-6 pb-12 md:px-10 md:pt-8">
      {lead ? <p className="border-b border-border pb-6 text-md leading-[1.7] text-muted-foreground">{lead}</p> : null}
      {/* Under the rule the body starts 32px down whatever its first block is; with no lead it starts at the top. */}
      <Markdown source={source} variant="document" className={lead ? "[&>:first-child]:mt-8" : "[&>:first-child]:mt-0"} />
    </article>
  );
}

/**
 * The code viewer's colors. They are CSS variables (`--code-*` in globals.css) so the dark theme swaps them; a token type that
 * is not listed keeps the text color.
 */
const CODE_THEME: PrismTheme = {
  plain: {},
  styles: [
    { types: ["comment", "prolog", "doctype", "cdata"], style: { color: "var(--code-comment)" } },
    { types: ["keyword", "boolean", "atrule", "important", "selector", "tag"], style: { color: "var(--code-keyword)" } },
    { types: ["string", "char", "attr-value", "template-string", "regex", "url"], style: { color: "var(--code-string)" } },
    { types: ["number"], style: { color: "var(--code-number)" } },
  ],
};

/** The file's lines, numbered and highlighted. The numbers are not selectable and not read out. */
export function CodeBody({ path, text, wrap }: { path: string; text: string; wrap: boolean }) {
  const code = React.useMemo(() => textLines(text).join("\n"), [text]);
  const language = React.useMemo(() => highlightLanguage(path, text), [path, text]);
  return (
    <div role="region" aria-label={path} tabIndex={0} className="overflow-x-auto py-4 font-mono text-2sm leading-[22px] text-foreground outline-none [tab-size:4] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring">
      <Highlight theme={CODE_THEME} code={code} language={language}>
        {({ tokens, getTokenProps }) => (
          <pre className={cn("m-0 font-[inherit]", !wrap && "w-max min-w-full")}>
            {text === ""
              ? null
              : tokens.map((line, index) => (
                  <span key={index} data-line={index + 1} className="flex">
                    <span aria-hidden className="w-[52px] flex-none pr-4 text-right text-muted-foreground tabular-nums select-none">
                      {index + 1}
                    </span>
                    <span className={cn("min-w-0 flex-1 pr-5", wrap ? "break-words whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")}>
                      {line.every((token) => token.empty || token.content === "")
                        ? " "
                        : line.map((token, key) => {
                            const { style, className } = getTokenProps({ token });
                            return (
                              <span key={key} style={style} className={className}>
                                {token.content}
                              </span>
                            );
                          })}
                    </span>
                  </span>
                ))}
          </pre>
        )}
      </Highlight>
    </div>
  );
}

/** A text file that is not Markdown: a bordered panel with the file's name, language and line count, Wrap, Copy and the numbered code. */
export function CodeViewer({ path, text }: { path: string; text: string }) {
  const { t } = useLocale();
  const [wrap, setWrap] = React.useState(false);
  const { copied, copy } = useCopy();
  return (
    <div className="mx-auto w-full max-w-[1040px] px-4 pt-6 pb-12 md:px-10 md:pt-8">
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-background py-1 pr-1.5 pl-4">
          <div className="flex min-w-0 items-center gap-2 text-2sm">
            <Code className="size-[15px] shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 font-mono font-semibold break-all">{path.split("/").pop()}</span>
            <span className="text-muted-foreground">
              {t("skillsLines", { language: languageLabel(path, text) ?? t("skillsLangText"), count: countLines(text) })}
            </span>
          </div>
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              aria-pressed={wrap}
              className="h-8 gap-1.5 px-2 text-2sm text-foreground/80 aria-pressed:bg-sidebar-accent [&_svg:not([class*='size-'])]:size-[15px]"
              onClick={() => setWrap((value) => !value)}
            >
              <WrapText aria-hidden />
              {t("skillsWrap")}
            </Button>
            <Button variant="ghost" className="h-8 gap-1.5 px-2 text-2sm text-foreground/80 [&_svg:not([class*='size-'])]:size-[15px]" onClick={() => void copy(text, "file")}>
              {copied === "file" ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied === "file" ? t("skillsCopied") : t("skillsCopy")}
            </Button>
          </div>
        </div>
        <CodeBody path={path} text={text} wrap={wrap} />
      </div>
    </div>
  );
}
