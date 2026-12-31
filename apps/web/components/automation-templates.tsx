"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Clock, ExternalLink } from "lucide-react";
import useSWR from "swr";
import { SearchInput } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { templateCopy } from "@/lib/automation-template-copy";
import {
  automationCategories, automationTools, filterAutomationTemplates,
  type AutomationTemplate, type AutomationTool, type MemberTemplate,
} from "@/lib/automation-templates";
import type { Locale } from "@/lib/locale";

type Template = AutomationTemplate & { installed?: boolean };

function Scope({ item, locale }: { item: Template; locale: Locale }) {
  const copy = templateCopy[locale];
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs font-medium">
      <span className="rounded-full border border-current/20 px-2 py-0.5">{copy[item.scope]}</span>
      {item.installed && <span className="inline-flex items-center gap-1 text-primary"><Check aria-hidden size={14} />{copy.installed}</span>}
    </span>
  );
}

export function TemplateBrowser({ items, locale, gallery, initialCategory = "all", onSelect }: {
  items: Template[];
  locale: Locale;
  gallery?: string;
  initialCategory?: "all" | Template["category"];
  onSelect?: (id: string) => void;
}) {
  const copy = templateCopy[locale];
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | Template["category"]>(initialCategory);
  const matches = filterAutomationTemplates(items, query, category);
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <SearchInput wrapperClassName={gallery ? "sm:w-80" : "min-w-0 sm:flex-1"} placeholder={copy.search} clearLabel={copy.clear}
          value={query} onChange={event => setQuery(event.target.value)} />
        <select aria-label={copy.category} value={category} onChange={event => setCategory(event.target.value as typeof category)}
          className="h-9 min-w-0 rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-ring">
          {(["all", ...automationCategories] as const).map(id => <option key={id} value={id}>{copy.categories[id]}</option>)}
        </select>
      </div>
      <div className={gallery ? "grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3" : "grid max-h-[min(50dvh,460px)] gap-2 overflow-y-auto overscroll-contain"}>
        {matches.map(item => {
          const body = (
            <>
              <span className="flex items-center justify-between gap-2">
                <Scope item={item} locale={locale} />
                {gallery ? <ArrowRight size={18} aria-hidden /> : <ChevronRight className="text-muted-foreground" size={16} aria-hidden />}
              </span>
              <span className={gallery ? "mt-4 text-xl font-semibold" : "mt-2 font-medium"}>{item.title}</span>
              <span className={gallery ? "mt-2 mb-5 text-[#524f49]" : "mt-1 mb-2 text-[13px] text-muted-foreground"}>{item.summary}</span>
              <span className="mt-auto text-xs font-medium">{item.recommendedTools.map(tool => automationTools[tool]).join(" · ") || copy.builtIn}</span>
            </>
          );
          return gallery ? (
            <a key={item.id} href={`${gallery}/${item.id}`}
              className="flex flex-col border-t border-[var(--rule)] py-6 hover:text-[var(--blue)] focus-visible:outline-[var(--blue)]">
              {body}
            </a>
          ) : (
            <button key={item.id} type="button" onClick={() => onSelect?.(item.id)}
              className="flex flex-col rounded-xl border p-3.5 text-left hover:bg-muted focus-visible:-outline-offset-2 focus-visible:outline-ring">
              {body}
            </button>
          );
        })}
      </div>
      {!matches.length && <p role="status" className="py-8 text-center text-sm">{copy.empty}</p>}
    </div>
  );
}

export function TemplateDetails({ item, locale, gallery = false }: { item: Template; locale: Locale; gallery?: boolean }) {
  const copy = templateCopy[locale];
  const Heading = gallery ? "h1" : "h3";
  return (
    <div className={gallery ? "space-y-6" : "space-y-4"}>
      <Scope item={item} locale={locale} />
      <div>
        <Heading className="text-lg leading-snug font-semibold [overflow-wrap:anywhere]">{item.title}</Heading>
        <p className={gallery ? "mt-5 text-lg" : "mt-1 text-muted-foreground"}>{item.description}</p>
      </div>
      <div>
        <p className="font-medium">{copy.does}</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {item.whatItDoes.map(step => <li key={step}>{step}</li>)}
        </ul>
      </div>
      <dl className="grid gap-3 border-t pt-4 sm:grid-cols-2">
        <div>
          <dt className="font-medium">{copy.cadence}</dt>
          <dd className="mt-1 flex items-center gap-1.5"><Clock size={15} aria-hidden />{item.suggestedCadence}</dd>
        </div>
        <div>
          <dt className="font-medium">{copy.tools}</dt>
          <dd className="mt-1">{item.recommendedTools.map(tool => automationTools[tool]).join(" · ") || copy.builtIn}</dd>
        </div>
      </dl>
    </div>
  );
}

type Handoff = { chatUrl: string; slackUrl: string; setupPrompt: string };

function TemplateSetup({ item, locale, base, refresh, gallery, onDone }: {
  item: MemberTemplate;
  locale: Locale;
  base: string;
  gallery: boolean;
  refresh: () => void;
  onDone: () => void;
}) {
  const copy = templateCopy[locale];
  const router = useRouter();
  const [skipped, setSkipped] = useState<AutomationTool[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<Handoff>();
  const tool = item.missingTools.find(id => !skipped.includes(id));

  async function install() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch(`${base}/${item.id}/install?locale=${locale}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rerun: item.installed }),
      });
      if (!response.ok) throw new Error();
      const { slackUrl, ...handoff } = await response.json() as Omit<Handoff, "slackUrl"> & { slackUrl: string | null };
      // Web chat is the only place to go on, so there is nothing to choose.
      if (!slackUrl) return router.push(handoff.chatUrl);
      setResult({ ...handoff, slackUrl });
      refresh();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  if (result) return (
    <div className="space-y-4">
      <h2 role="status" className="flex items-center gap-2 text-lg font-semibold"><Check size={19} aria-hidden />{copy.started}</h2>
      <p>{copy.next}</p>
      <label className="block">{copy.paste}
        <textarea readOnly value={result.setupPrompt} onFocus={event => event.target.select()}
          className="mt-2 block h-28 w-full rounded-md border p-2 text-sm" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <a className={buttonVariants()} href={result.chatUrl}>{copy.web}</a>
        <a className={buttonVariants({ variant: "outline" })} href={result.slackUrl}
          target="_blank" rel="noopener noreferrer">{copy.slack}<ExternalLink aria-hidden /></a>
        <Button variant="ghost" onClick={onDone}>{copy.done}</Button>
      </div>
    </div>
  );

  return (
    <>
      <TemplateDetails item={item} locale={locale} gallery={gallery} />
      {tool ? (
        <div className="space-y-2 border-t pt-4">
          {item.scope === "team" && tool !== "slack" && <p className="text-sm">{copy.teamNote}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <a className={buttonVariants({ className: "h-auto min-h-9 whitespace-normal" })}
              href={tool === "slack" ? "/channels" : `/connector/${tool}?add`} target="_blank" rel="noopener noreferrer">
              {copy.connect(automationTools[tool])}<ExternalLink aria-hidden />
            </a>
            <Button variant="outline" onClick={refresh}>{copy.check}</Button>
            <Button variant="ghost" onClick={() => setSkipped([...skipped, tool])}>{copy.skip}</Button>
          </div>
        </div>
      ) : (
        <Button onClick={install} disabled={busy}>{item.installed ? copy.rerun : copy.setup}</Button>
      )}
      {failed && <p role="alert" className="text-sm text-destructive">{copy.saveError}</p>}
    </>
  );
}

async function loadTemplates(url: string): Promise<MemberTemplate[]> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error();
  return (await response.json()).items;
}

/** Public install links open the same setup step as a selection in New task. */
export function MemberTemplates({ orgId, locale, templateId, initialCategory = "all", onDone }: {
  orgId: string;
  locale: Locale;
  templateId?: string;
  initialCategory?: "all" | AutomationTemplate["category"];
  onDone?: () => void;
}) {
  const router = useRouter();
  const base = `/api/orgs/${encodeURIComponent(orgId)}/automation-templates`;
  const { data, error, mutate } = useSWR(`${base}?locale=${locale}`, loadTemplates, {
    revalidateOnFocus: true, focusThrottleInterval: 0,
  });
  const refresh = () => { void mutate(); };
  const copy = templateCopy[locale];
  const [selected, setSelected] = useState(templateId);
  const item = data?.find(entry => entry.id === selected);
  if ((!data && error) || (data && selected && !item)) {
    return <div role="alert">{copy.failed} <Button variant="outline" onClick={refresh}>{copy.retry}</Button></div>;
  }
  if (!data) return <Skeleton className="h-44" />;
  return (
    <div className="min-w-0 space-y-5">
      {!templateId && <div hidden={!!item}><TemplateBrowser items={data} locale={locale} initialCategory={initialCategory} onSelect={setSelected} /></div>}
      {item && (
        <>
          {!templateId && <button type="button" className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
            onClick={() => setSelected(undefined)}><ArrowLeft size={15} aria-hidden />{copy.back}</button>}
          <TemplateSetup key={item.id} item={item} locale={locale} base={base} refresh={refresh} gallery={!!templateId}
            onDone={onDone ?? (() => router.push("/reminders"))} />
        </>
      )}
    </div>
  );
}
