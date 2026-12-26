"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ChatHistory } from "@waka/protocol/api";
import { firstUpdateMessage, MORNING, readReport, updateRequest, type Report } from "@waka/protocol/morning-updates";
import { MAX_REPLY_WAIT_MS, webReplyPrefix } from "@waka/protocol/web-chat";
import { Check, ChevronLeft, LoaderCircle } from "lucide-react";
import { cn } from "cn";

import { ServiceIcon } from "@/components/connector-shared";
import { Markdown } from "@/components/markdown";
import { PhoneSheet } from "@/components/phone-sheet";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SignInService } from "@/lib/api/catalog-connection";
import { createOrgReminder, updateOrgReminder } from "@/lib/api/real-client";
import { START_PATH } from "@/lib/auth/post-auth-destination";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { START_UPDATES, updateHref, type StartUpdateId } from "@/lib/start-updates";

import { UPDATE_TITLE } from "../pick-view";
import { ctaClass, paleCtaClass, plainCtaClass, StartPage } from "../start-page";

const CHAT = "/eve/v1/web";
const POLL_MS = 2_000;
/** How many answers in a row may know nothing of the request before it counts as lost. */
const LOST_AFTER = 4;

/**
 * Waka's reply to the request that begins the conversation `job`, or null when there will be none. A conversation that has
 * begun is only followed: Waka may already work on the request.
 */
async function replyOf(job: string, begin: () => Promise<unknown>, onBegun: () => void, signal: AbortSignal): Promise<string | null> {
  const until = Date.now() + MAX_REPLY_WAIT_MS;
  let asked = false;
  for (let unknown = 0; unknown < LOST_AFTER && Date.now() < until; await new Promise((resolve) => setTimeout(resolve, POLL_MS))) {
    const response = await fetch(`${CHAT}?${new URLSearchParams({ conversation: job, watch: job })}`, { cache: "no-store", signal }).catch(() => null);
    signal.throwIfAborted();
    // The phone is offline or the server is busy, which says nothing about the request.
    if (!response || response.status >= 500) continue;
    if (response.status === 404 && !asked) {
      asked = true;
      await begin();
      continue;
    }
    const history = response.ok ? await response.json() as ChatHistory : null;
    if (history) onBegun();
    if (history?.pending?.includes(job) || history?.running?.messageId === job) { unknown = 0; continue; }
    const reply = history?.messages.findLast(({ id, role }) => role === "assistant" && id.startsWith(webReplyPrefix(job)));
    if (reply) return reply.parts.map((part) => part.type === "text" ? part.text : "").join("");
    unknown += 1;
  }
  return null;
}

/** Each point stands on a line of its own, so what joins it to the sentence about it goes. */
const splitPoints = (markdown: string) => markdown.replace(/^(\s*[-*+] +\*\*.+?)[:：.。]?(\*\*) *(?:[:：,，.。] *|[–—-] +)?/gm, "$1$2 ");

const pointsClass = cn(
  "mt-6 [&_p]:text-md [&_p]:text-muted-foreground",
  "[&_ul]:my-0 [&_ul]:list-none [&_ul]:divide-y [&_ul]:divide-border [&_ul]:overflow-hidden [&_ul]:rounded-xl [&_ul]:border [&_ul]:border-border [&_ul]:bg-card [&_ul]:pl-0",
  "[&_li]:my-0 [&_li]:px-4 [&_li]:py-3 [&_li]:text-sm [&_li]:text-muted-foreground [&_li_p]:my-0 [&_li_p]:text-sm",
  "[&_li_strong:first-child]:block [&_li_strong:first-child]:text-md [&_li_strong:first-child]:font-semibold [&_li_strong:first-child]:text-foreground",
);

const TALLEST_BAR = 98;
const LEAST_BAR = 6;

/** One bar for each day. The last is the news, and the first is the same weekday before it. */
function Bars({ days }: { days: Report["days"] }) {
  const { t, locale } = useLocale();
  const most = Math.max(...days.map(({ value }) => value), 1);
  const dates = days.map(({ day }) => new Date(`${day}T00:00:00Z`));
  const last = days.length - 1;
  const name = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  return (
    <div role="img" aria-label={t("startDays", { count: days.length })} className="mt-6 flex items-end gap-2">
      {days.map(({ value }, index) => (
        <div key={index} className="flex min-w-0 flex-1 flex-col items-center gap-2">
          <div
            className={cn("w-full rounded-md", index === last ? "bg-primary" : index === 0 && dates[0]!.getUTCDay() === dates[last]!.getUTCDay() ? "bg-primary/40" : "bg-primary/15")}
            style={{ height: Math.max(LEAST_BAR, TALLEST_BAR * value / most) }}
          />
          <span className={cn("text-xs", index === last ? "font-semibold" : "text-muted-foreground")}>{name.format(dates[index])}</span>
        </div>
      ))}
    </div>
  );
}

const minuteOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const clockOf = (minute: number) => [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":");

/** The automation that has an update come again. `minute` is its minute of the day. */
type Repeats = { id: string; minute: number; paused: boolean; inSlack: boolean };

/**
 * Shows the first report of an update as soon as Waka has written it. With Slack it also goes to the member's own chat with
 * Waka there by itself, and so do the next ones. Without Slack, or when that did not work, the member says whether they want
 * the next ones here.
 */
export function ReportView({ orgId, update, service, job, slack, personName, repeats, ended, onward }: {
  orgId: string;
  update: StartUpdateId;
  /** What Waka reads for it. Null when it needs no tool. */
  service: SignInService | null;
  /** The conversation that Waka writes the report in. */
  job: string;
  /** The team has Waka in Slack. */
  slack: boolean;
  personName: string;
  repeats: Repeats | null;
  /** There was such an automation, and it is gone. */
  ended: boolean;
  onward: string;
}) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const title = t(UPDATE_TITLE[update]);
  /** Undefined while Waka works, and null when nothing came of it. */
  const [report, setReport] = useState<Report | null>();
  /** The server knows the conversation. */
  const [begun, setBegun] = useState(false);
  /** The member decides where the next ones go. */
  const [asks, setAsks] = useState(!slack);
  /** Slack has confirmed the report. */
  const [sent, setSent] = useState(false);
  const [refused, setRefused] = useState<TranslationKey | null>(null);
  /** The time in the open sheet. */
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  /** The report goes to Slack by itself once, however often this renders. */
  const wentOut = useRef(false);

  const { weekday } = START_UPDATES.find(({ id }) => id === update)!;
  const schedule = (time: string) => ({ kind: "weekly", time, weekdays: weekday ? [weekday] : [1, 2, 3, 4, 5, 6, 7] });
  const shown = (minute: number) => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(minute * 60_000));
  const when = (minute: number) => t(weekday ? "startMondays" : "startDaily", { time: shown(minute) });
  const morning = minuteOf(MORNING);
  const request = (form: "report" | "message") => updateRequest(update, service?.name ?? "", form, locale);

  useEffect(() => {
    const left = new AbortController();
    const begin = () => fetch(CHAT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: job, messages: [{
        id: job, role: "user", parts: [{ type: "text", text: request("report") }], metadata: { job: { title, ...(service && { service: service.service }), quiet: true } },
      }] }),
      // The reply is read from the conversation, which also has it after a reload.
    }).then((response) => response.body?.cancel()).catch(() => {});
    void replyOf(job, begin, () => setBegun(true), left.signal).then((reply) => {
      const read = reply === null ? null : readReport(reply);
      // Waka asks something first, or says why there is no number.
      if (reply !== null && !read) return router.replace(`/chat?job=${job}`);
      setReport(read);
    }, () => { /* The person left the page. */ });
    return () => left.abort();
    // The request belongs to the conversation. Another language or a renamed service does not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job]);

  /** Has Waka do this again at its time, and write to the member in Slack or in their web chat on this site, which is one conversation. */
  const create = (platform: "slack" | "web") => createOrgReminder(orgId, {
    title, schedule: schedule(MORNING), platform, entryPoint: "start",
    ...(platform === "web" ? { instruction: request("report") } : {
      instruction: request("message"), job,
      ...(report && { firstResult: firstUpdateMessage(report, { name: personName.split(/\s+/)[0]!, when: when(morning), locale }) }),
    }),
  });

  function repeat(platform: "slack" | "web") {
    if (platform === "slack") { wentOut.current = true; setAsks(false); }
    setRefused(null);
    startSaving(async () => {
      const { body } = await create(platform);
      const made = body.reminder as { id: string } | undefined;
      startSaving(() => {
        setSent(Boolean(body.firstResultSent));
        setAsks(!made);
        setRefused(made ? null : errorCopyKey(body.error));
        if (made && platform === "web") router.replace(`${updateHref(update)}?${new URLSearchParams({ job, task: made.id })}`, { scroll: false });
        // A dropped connection says nothing about the automation. The page looks for it again.
        else router.refresh();
      });
    });
  }

  useEffect(() => {
    if (report && slack && !repeats && !ended && !wentOut.current) repeat("slack");
    // The report alone starts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report]);

  /** The report is not here yet. In Slack the next ones come all the same. */
  function leave() {
    if (slack && !repeats && !ended && !wentOut.current) {
      wentOut.current = true;
      void create("slack");
    }
    router.push(onward);
  }

  const change = (id: string, patch: { schedule?: object; status: "active" | "paused" }) => startSaving(async () => {
    const { status, body } = await updateOrgReminder(orgId, id, patch);
    startSaving(() => {
      if (status < 200 || status >= 300) return setRefused(errorCopyKey(body.error));
      setRefused(null);
      setDraft(null);
      router.refresh();
    });
  });

  const back = (
    <Link href={START_PATH} className="-mt-2 mb-3 -ml-1 inline-flex min-h-10 items-center gap-1 text-md font-medium text-primary hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-ring">
      <ChevronLeft aria-hidden className="size-5" />{t("startAnother")}
    </Link>
  );

  if (report === undefined) {
    return (
      <StartPage
        live
        top={back}
        title={t("startWorking")}
        about={t("startWorkingAbout")}
        foot={<button type="button" disabled={!begun} onClick={leave} className={plainCtaClass}>{t("startLeave")}</button>}
      >
        <p className="mt-6 flex min-h-16 items-center gap-3 rounded-xl border border-border bg-card px-4 text-md font-semibold">
          {service ? <ServiceIcon name={service.name} url={service.iconUrl} className="size-7 rounded-sm" /> : null}
          <span className="min-w-0 flex-1">{title}</span>
          <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin text-primary motion-reduce:animate-none" />
        </p>
      </StartPage>
    );
  }
  if (report === null) {
    return (
      <StartPage
        live
        top={back}
        title={t("startNoUpdate")}
        foot={(
          <div className="space-y-2">
            <Link href={updateHref(update)} replace prefetch={false} className={cn(buttonVariants(), ctaClass)}>{t("loginRetry")}</Link>
            <Link href={onward} className={plainCtaClass}>{t("startSkip")}</Link>
          </div>
        )}
      />
    );
  }

  const deciding = asks && !repeats && !ended;
  const trouble = refused ? <p role="alert" className="text-center text-sm text-destructive">{t(refused)}</p> : null;
  const spinner = saving ? <LoaderCircle aria-hidden className="size-5 animate-spin motion-reduce:animate-none" /> : null;
  const done = "flex items-center gap-1.5 font-semibold text-success";
  const tick = <Check aria-hidden className="size-5 shrink-0" strokeWidth={2.5} />;
  return (
    <StartPage
      live
      top={deciding ? back : null}
      foot={deciding ? (
        <div className="space-y-2">
          {trouble}
          {slack ? <Button disabled={saving} onClick={() => repeat("slack")} className={ctaClass}>{t("loginRetry")}</Button> : null}
          <Button disabled={saving} aria-busy={saving} onClick={() => repeat("web")} className={cn(slack ? paleCtaClass : ctaClass, "leading-6 whitespace-normal")}>
            {spinner}{t(weekday ? "startGetMondays" : "startGetDaily", { time: shown(morning) })}
          </Button>
          <Link href={onward} className={plainCtaClass}>{t("startNotNow")}</Link>
        </div>
      ) : (
        <div className="space-y-2">
          {ended ? null : (
            <div className="flex flex-col items-center text-center text-md">
              <p role="status" className={sent ? done : "text-muted-foreground"}>
                {sent ? <>{tick}{t("startSentToYou")}</> : !repeats ? t("startSending") : repeats.inSlack && !repeats.paused ? t("startNextInSlack") : null}
              </p>
              <p className="flex min-h-10 flex-wrap items-center justify-center gap-x-3">
                <span className={repeats && !repeats.inSlack && !repeats.paused ? done : "text-muted-foreground"}>
                  {repeats?.paused ? t("slackChannelsPausedShort") : <>{repeats && !repeats.inSlack ? tick : null}{when(repeats?.minute ?? morning)}</>}
                </span>
                {repeats ? (
                  <button type="button" onClick={() => { setRefused(null); setDraft(clockOf(repeats.minute)); }} className="min-h-10 cursor-pointer font-medium text-primary hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-ring">{t("startChangeTime")}</button>
                ) : null}
              </p>
            </div>
          )}
          <Link href={onward} className={cn(buttonVariants(), ctaClass)}>{t("loginContinue")}</Link>
          <Link href={START_PATH} className={paleCtaClass}>{t("startAddAnother")}</Link>
        </div>
      )}
    >
      <p className="text-lg text-muted-foreground">{report.lead}</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight text-balance tabular-nums">{report.headline}</h1>
      {report.note ? <p className="mt-1 text-md text-muted-foreground">{report.note}</p> : null}
      {report.days.length ? <Bars days={report.days} /> : null}
      {report.rest ? <Markdown source={splitPoints(report.rest)} className={pointsClass} /> : null}

      {repeats ? (
        <PhoneSheet open={draft !== null} title={t("startChangeTime")} close={t("close")} onClose={() => setDraft(null)}>
          <form
            className="mt-4 space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              // A new time also turns a paused one on again.
              if (draft) change(repeats.id, { schedule: schedule(draft), status: "active" });
            }}
          >
            <Input type="time" required value={draft ?? clockOf(repeats.minute)} onChange={(event) => setDraft(event.target.value)} aria-label={t("startChangeTime")} className="mb-4 h-16 justify-center rounded-2xl text-center text-2.5xl font-semibold tabular-nums md:text-2.5xl" />
            {trouble}
            <Button type="submit" disabled={saving || !draft} aria-busy={saving} className={ctaClass}>{spinner}{t("save")}</Button>
            {repeats.paused ? null : <button type="button" disabled={saving} onClick={() => change(repeats.id, { status: "paused" })} className={plainCtaClass}>{t("skillsTurnOff")}</button>}
          </form>
        </PhoneSheet>
      ) : null}
    </StartPage>
  );
}
