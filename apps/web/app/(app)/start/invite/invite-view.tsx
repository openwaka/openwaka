"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { SlackInvitations, SlackPeople, SlackPerson } from "@waka/protocol/api";
import { ChevronRight, LoaderCircle, Search } from "lucide-react";
import { cn } from "cn";

import { ServiceIcon } from "@/components/connector-shared";
import { PersonAvatar } from "@/components/person-avatar";
import { PhoneSheet } from "@/components/phone-sheet";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WakaMark } from "@/components/waka-mark";
import { DEPARTMENT_NAME } from "@/lib/departments";
import { useLocale, type Locale } from "@/lib/i18n";

import { cardClass, ctaClass, plainCtaClass, StartPage } from "../start-page";
import { WORK } from "./invite-work";

/** One request writes to at most this many people. */
const AT_ONCE = 100;

function Face({ person, className }: { person: SlackPerson; className?: string }) {
  const [failed, setFailed] = useState(false);
  return person.image && !failed
    // eslint-disable-next-line @next/next/no-img-element -- Slack serves it, at about this size.
    ? <img src={person.image} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} className={cn("size-8 shrink-0 rounded-full object-cover", className)} />
    : <PersonAvatar id={person.id} label={person.name} className={cn("size-8", className)} />;
}

const firstName = ({ name }: SlackPerson) => name.split(/\s+/)[0]!;
const listNames = (names: string[], locale: Locale) => names.join(locale === "zh" ? "、" : ", ");

/**
 * Invites people of the team's Slack workspace. Everyone is chosen at first, and the admin can leave people out.
 * Waka writes to nobody until the admin sends it.
 */
export function InviteView({ orgId, icons, home }: { orgId: string; /** The logos of `WORK`. */ icons: (string | null)[]; home: string }) {
  const { t, locale } = useLocale();
  const [slack, setSlack] = useState<SlackPeople | "failed" | null>(null);
  const [tries, setTries] = useState(0);
  /** Null until the admin chooses: everyone. */
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [sheet, setSheet] = useState<"people" | "message" | null>(null);
  const [query, setQuery] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState({ sent: 0, failed: 0 });
  const path = `/api/orgs/${orgId}/channels/slack/people`;

  useEffect(() => {
    let live = true;
    void fetch(path).then(async (response) => response.ok ? await response.json() as SlackPeople : null).catch(() => null)
      .then((read) => { if (live) setSlack(read ?? "failed"); });
    return () => { live = false; };
  }, [path, tries]);

  const people = slack && slack !== "failed" ? slack.people.filter(({ state }) => state === "new") : [];
  const picked = people.filter(({ id }) => chosen?.includes(id) ?? true);
  const pickedIds = picked.map(({ id }) => id);
  const everyone = picked.length > 1 && picked.length === people.length;
  const shown = picked.length ? picked : people;
  const count = (amount: number) => t(amount === 1 ? "startPerson" : "startPeople", { count: amount });
  const found = people.filter(({ name }) => name.toLowerCase().includes(query.trim().toLowerCase()));
  const openPeople = () => { setQuery(""); setSheet("people"); };

  /** Whoever it did not reach is still chosen, for another try. */
  async function send() {
    setSending(true);
    const ids = pickedIds;
    const reached: string[] = [];
    const missed: string[] = [];
    for (let start = 0; start < ids.length; start += AT_ONCE) {
      const some = ids.slice(start, start + AT_ONCE);
      const answer = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: some }) })
        .then(async (response) => response.ok ? await response.json() as SlackInvitations : null).catch(() => null);
      reached.push(...answer?.sent ?? []);
      missed.push(...answer ? answer.failed : some);
    }
    setSlack((before) => before && before !== "failed" ? { ...before, people: before.people.map((person) => reached.includes(person.id) ? { ...person, state: "invited" } : person) } : before);
    setChosen(missed);
    setResult(({ sent }) => ({ sent: sent + reached.length, failed: missed.length }));
    setSending(false);
  }

  if (result.sent && !result.failed) {
    return (
      <StartPage
        className="flex flex-col items-center justify-center text-center"
        done={t("startSent", { people: count(result.sent) })}
        title={t("startAllSet")}
        about={t("startAllSetAbout")}
        foot={<Link href={home} className={cn(buttonVariants(), ctaClass)}>{t("startBrowser")}</Link>}
      />
    );
  }

  return (
    <StartPage
      title={t("startInviteTitle")}
      about={t("startInviteAbout")}
      foot={(
        <div className="space-y-2">
          {result.failed ? <p role="alert" className="text-center text-sm text-destructive">{t("startInviteFailed", { people: count(result.failed) })}</p> : null}
          {people.length ? (
            <>
              <p className="flex flex-wrap items-center justify-center gap-x-2 text-center text-sm text-muted-foreground">
                {t("startOneMessage")}
                <button type="button" onClick={() => setSheet("message")} className="min-h-10 cursor-pointer font-medium text-primary hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-ring">{t("startSeeIt")}</button>
              </p>
              <Button disabled={sending} aria-busy={sending} onClick={() => picked.length ? void send() : openPeople()} className={ctaClass}>
                {sending ? <LoaderCircle aria-hidden className="size-5 animate-spin motion-reduce:animate-none" /> : null}
                {!picked.length ? t("startChoose") : everyone ? t("startInviteAll", { count: picked.length }) : t("startInviteSome", { people: count(picked.length) })}
              </Button>
            </>
          ) : null}
          {slack && slack !== "failed" && !people.length
            ? <Link href={home} className={cn(buttonVariants(), ctaClass)}>{t("loginContinue")}</Link>
            : <Link href={home} className={plainCtaClass}>{t("startInviteLater")}</Link>}
        </div>
      )}
    >
      <ul className={cn(cardClass, "mt-5 divide-y divide-border")}>
        {WORK.map(({ service, title, department }, index) => (
          <li key={service} className="flex min-h-16 items-center gap-3 px-4 py-2">
            <ServiceIcon name={t(title)} url={icons[index] ?? null} className="size-7 rounded-sm" />
            <span className="min-w-0">
              <span className="block text-md font-semibold">{t(title)}</span>
              <span className="block text-sm text-muted-foreground">{t(DEPARTMENT_NAME[department])}</span>
            </span>
          </li>
        ))}
      </ul>
      {!slack ? (
        <p role="status" className={cn(cardClass, "mt-3 flex min-h-16 items-center gap-3 px-4 text-md text-muted-foreground")}>
          <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin text-primary motion-reduce:animate-none" />
          {t("startPeopleLoading")}
        </p>
      ) : slack === "failed" ? (
        <p className={cn(cardClass, "mt-3 flex min-h-16 items-center justify-between gap-3 px-4 text-md")}>
          {t("startPeopleFailed")}
          <button type="button" onClick={() => { setSlack(null); setTries((before) => before + 1); }} className="min-h-10 shrink-0 cursor-pointer font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">{t("loginRetry")}</button>
        </p>
      ) : people.length ? (
        <button type="button" onClick={openPeople} className={cn(cardClass, "mt-3 flex min-h-16 w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}>
          <span aria-hidden className="flex shrink-0">
            {shown.slice(0, 3).map((person, index) => <Face key={person.id} person={person} className={cn("box-content border-2 border-card", index > 0 && "-ml-3")} />)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-md font-semibold">
              {!picked.length ? t(people.length === 1 ? "startInSlackOne" : "startInSlack", { count: people.length }) : everyone ? t("startEveryone", { count: picked.length }) : count(picked.length)}
            </span>
            <span className="block truncate text-sm text-muted-foreground">
              {shown.length > 3 ? t("startAndMore", { names: listNames(shown.slice(0, 2).map(firstName), locale), count: shown.length - 2 }) : listNames(shown.map(firstName), locale)}
            </span>
          </span>
          <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        </button>
      ) : (
        <p className={cn(cardClass, "mt-3 px-4 py-5 text-md text-muted-foreground")}>{t("startNobody")}</p>
      )}

      <PhoneSheet open={sheet === "people"} title={t("startWho")} close={t("close")} onClose={() => setSheet(null)}>
        <div className="relative mt-3 shrink-0">
          <Search aria-hidden className="pointer-events-none absolute top-3 left-3 size-5 text-muted-foreground" strokeWidth={1.8} />
          <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("startSearchPeople")} aria-label={t("startSearchPeople")} autoComplete="off" enterKeyHint="search" className="h-11 pl-10" />
        </div>
        <ul className="-mx-2 mt-2 min-h-40 flex-1 overflow-y-auto px-2">
          {!query.trim() && people.length > 1 ? (
            <li>
              <label className="flex min-h-12 cursor-pointer items-center gap-3 px-2 text-md font-semibold">
                <span className="flex-1">{t("startAll", { count: people.length })}</span>
                <input type="checkbox" checked={everyone} onChange={() => setChosen(everyone ? [] : people.map(({ id }) => id))} className="size-5 shrink-0 accent-primary" />
              </label>
            </li>
          ) : null}
          {found.map((person) => (
            <li key={person.id}>
              <label className="flex min-h-12 cursor-pointer items-center gap-3 px-2 text-md">
                <Face person={person} />
                <span className="min-w-0 flex-1 truncate">{person.name}</span>
                <input type="checkbox" checked={pickedIds.includes(person.id)} onChange={() => setChosen(pickedIds.includes(person.id) ? pickedIds.filter((id) => id !== person.id) : [...pickedIds, person.id])} className="size-5 shrink-0 accent-primary" />
              </label>
            </li>
          ))}
          {found.length ? null : <li role="status" className="px-2 py-4 text-md text-muted-foreground">{t("startNoPeople")}</li>}
        </ul>
        <Button onClick={() => setSheet(null)} className={cn(ctaClass, "mt-3")}>{picked.length ? t("startDonePeople", { people: count(picked.length) }) : t("connectToolsDone")}</Button>
      </PhoneSheet>
      <PhoneSheet open={sheet === "message"} title={t("startPreview")} close={t("close")} onClose={() => setSheet(null)}>
        <div className="mt-3 flex gap-3 overflow-y-auto rounded-2xl bg-muted p-4">
          <WakaMark className="size-10 shrink-0" />
          <div className="min-w-0">
            <p className="text-md font-semibold">Setall</p>
            <p className="text-md">{slack && slack !== "failed" ? slack.message : null}</p>
          </div>
        </div>
      </PhoneSheet>
    </StartPage>
  );
}
