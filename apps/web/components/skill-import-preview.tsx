"use client";

import { Check } from "lucide-react";

import { SkillReviewFile } from "@/components/skill-viewers";
import type { SkillImportResult } from "@/lib/api/skill-types";
import { useLocale } from "@/lib/i18n";
import { SKILL_REVIEW_COPY } from "@/lib/skill-review-copy";
import { SKILL_FILE, sortSkillPaths } from "@/lib/skills-model";

/** The parsed dry run only: no fetching, storage writes or installation controls. */
export function SkillImportPreview({ result }: { result: SkillImportResult }) {
  const { t, locale } = useLocale();
  const scripts = result.scripts ?? [];
  // Scripts follow SKILL.md, so a long list cannot hide them at its end.
  const rank = (path: string) => path === SKILL_FILE ? 0 : scripts.includes(path) ? 1 : 2;
  const paths = sortSkillPaths(result.files.map(file => file.path)).sort((a, b) => rank(a) - rank(b));
  const skippedShown = result.skipped.slice(0, 3);
  const missing = {
    en: { binary: "This is a binary file and cannot be shown as text.", limit: "This file is not shown because the preview has a 2 MiB text limit." },
    zh: { binary: "这是二进制文件，无法显示为文本。", limit: "预览文本上限为 2 MiB，因此未显示此文件。" },
    "pt-BR": { binary: "Este arquivo é binário e não pode ser exibido como texto.", limit: "Este arquivo não é exibido porque a prévia tem um limite de 2 MiB de texto." },
    de: { binary: "Diese Binärdatei kann nicht als Text angezeigt werden.", limit: "Diese Datei wird wegen der Textgrenze von 2 MiB für die Vorschau nicht angezeigt." },
  }[locale];
  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-border p-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium break-all text-foreground">{result.name}</h3>
        <p className="text-2sm break-words text-muted-foreground">{result.description}</p>
      </div>
      {result.commit ? <p className="break-all font-mono text-xs">Git commit {result.commit}</p> : null}
      {result.exists ? <p role="alert" className="border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-sm font-medium">{t("skillsReplaceWarning")}</p> : null}
      {result.ignoredFields?.length ? <p>{t("skillsIgnoredFields", { fields: result.ignoredFields.join(", ") })}</p> : null}
      {result.connectors?.length ? <p>{t("skillsConnectorList", { fields: result.connectors.join(", ") })}</p> : null}
      <div role="region" aria-label={result.name} tabIndex={0} className="max-h-[45dvh] space-y-1.5 overflow-y-auto">
        {paths.map(path => {
          const file = result.files.find(file => file.path === path)!;
          return <SkillReviewFile key={path} file={{ ...file, text: file.text ?? null }}
            notText={missing[file.notShown ?? "limit"]} badge={scripts.includes(path) ? SKILL_REVIEW_COPY[locale].script : undefined} />;
        })}
      </div>
      <p className="text-2sm text-muted-foreground">{t("skillsReviewCount", { count: result.files.length })}</p>
      {result.skipped.length ? <p className="text-2sm break-all text-muted-foreground">{t("skillsReviewSkipped", {
        count: result.skipped.length, files: `${skippedShown.join(", ")}${result.skipped.length > skippedShown.length ? "…" : ""}`,
      })}</p> : null}
      <p className="flex items-center gap-1.5 text-2sm text-success"><Check className="size-4" aria-hidden />{t("skillsReviewValid")}</p>
    </div>
  );
}
