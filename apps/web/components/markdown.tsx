import * as React from "react";
import { cn } from "cn";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

import { endBareUrls } from "@/lib/bare-urls";

/**
 * Render a skill's SKILL.md body as HTML. micromark escapes raw HTML and drops unsafe links such as javascript: by
 * default, so the content may come from other authors or the model.
 */
export function Markdown({ source, className, variant = "default", inert = false }: {
  source: string; className?: string; variant?: "default" | "document"; inert?: boolean;
}) {
  // A package preview must not fetch remote images or turn publisher text into navigation.
  const html = React.useMemo(() => inert
    ? micromark(source, { extensions: [{ disable: { null: ["labelStartImage", "labelStartLink", "autolink"] } }] })
    : micromark(endBareUrls(source), { extensions: [gfm()], htmlExtensions: [gfmHtml()] }), [source, inert]);
  return (
    <div
      className={cn(
        "min-w-0 text-foreground break-words",
        variant === "document"
          ? [
              // The reading column of the skills pages: 15px / 1.75 body, 26px and 18px headings.
              "text-md leading-[1.75]",
              "[&_h1]:mt-8 [&_h1]:mb-3 [&_h1]:text-2.5xl [&_h1]:leading-[1.25] [&_h1]:font-semibold [&_h1]:tracking-[-0.02em]",
              "[&_h2]:mt-8 [&_h2]:mb-3 [&_h2]:text-lg [&_h2]:leading-[1.3] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em]",
              "[&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-md [&_h3]:font-semibold",
              "[&_p]:mt-0 [&_p]:mb-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:mb-1.5 [&_strong]:font-semibold",
              "[&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-px [&_code]:font-mono [&_code]:text-2sm",
            ]
          : [
              "text-sm leading-6",
              "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h1:first-child]:mt-0",
              "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_h2:first-child]:mt-0",
              "[&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:text-sm [&_h3]:font-semibold [&_h3:first-child]:mt-0",
              "[&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5",
              "[&_code]:bg-muted [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[13px]",
            ],
        "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
        "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted [&_pre]:p-3",
        "[&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
        "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left",
        "[&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_hr]:my-4 [&_hr]:border-border",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
