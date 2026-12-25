"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { LoaderCircle, Mail } from "lucide-react";

import { ChannelLogo } from "@/components/brand-icons";
import { GoogleMark } from "@/components/google-mark";
import { LeaveAppSheet, type LeaveAppCopy } from "@/components/leave-app-sheet";
import { signInStarted } from "@/lib/analytics/access-flow";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { ownBrowser } from "@/lib/in-app-browser";

type Way = "email" | "microsoft" | "google";
type Copy = { slack: string; more: string; ways: Record<Way, { name: string; label: string }>; leave: LeaveAppCopy };

const subscribe = () => () => {};
const focusClass = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

/**
 * The sign-in buttons of an ad's page. Slack comes first, because allowing Waka there makes the account and the team and
 * adds Waka to the workspace in one step. The others start here too, so nobody has to choose again on the login page.
 */
export function AdSignIn({ slackHref, next, providers, copy }: {
  slackHref: string;
  /** Where signing in leads. */
  next: string;
  providers: Record<Exclude<Way, "email">, boolean>;
  copy: Copy;
}) {
  // The page is prerendered, so the browser is known only here.
  const userAgent = useSyncExternalStore(subscribe, () => navigator.userAgent, () => null);
  const [starting, setStarting] = useState<Way | null>(null);
  /** This page's address, once the person has to open it in their own browser. */
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    // Going back from the provider can restore this page as it was left.
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setStarting(null); };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  const leaves = userAgent !== null && ownBrowser(userAgent) !== null;
  // Google signs nobody in inside an app, so there it comes last.
  const order: Way[] = leaves ? ["email", "microsoft", "google"] : ["google", "email", "microsoft"];
  const login = loginHref(next);

  async function start(way: Exclude<Way, "email">) {
    if (starting) return;
    if (way === "google" && leaves) return setAddress(window.location.href);
    setStarting(way);
    signInStarted(way);
    const opened = await fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: way, callbackURL: login, errorCallbackURL: way === "google" ? login : `${login}&via=${way}` }),
    }).then((response) => response.ok ? response.json() as Promise<{ url?: string }> : null).catch(() => null);
    // The login page offers the same ways, and says what is wrong with one.
    window.location.assign(opened?.url ?? login);
  }

  const pill = `flex h-12 min-w-0 cursor-pointer items-center justify-center gap-2 rounded-full border border-white/45 px-2 text-[15px] font-semibold transition-colors hover:bg-white/10 ${focusClass}`;
  const icon = "flex size-[22px] shrink-0 items-center justify-center rounded-md bg-white text-[#111111]";
  return (
    <>
      <a href={slackHref} className={`flex h-14 items-center justify-center gap-2.5 rounded-full bg-white px-6 text-lg font-semibold text-[#111111] transition-colors hover:bg-[#F4F4F4] ${focusClass}`}>
        <ChannelLogo id="slack" className="size-6" />
        {copy.slack}
      </a>
      {/* Kept back until the browser is known, so that no button changes place under a finger. */}
      <ul aria-label={copy.more} className={`mt-3 grid auto-cols-fr grid-flow-col gap-2.5 ${userAgent === null ? "invisible" : ""}`}>
        {order.filter((way) => way === "email" || providers[way]).map((way) => {
          const { name, label } = copy.ways[way];
          return (
            <li key={way} className="flex min-w-0 flex-col">
              {way === "email" ? (
                <a href={login} aria-label={label} className={pill}><span className={icon}><Mail aria-hidden className="size-3.5" /></span>{name}</a>
              ) : (
                <button type="button" aria-label={label} aria-busy={starting === way} onClick={() => void start(way)} className={pill}>
                  <span className={icon}>
                    {starting === way ? <LoaderCircle aria-hidden className="size-3.5 animate-spin text-[#1029D6] motion-reduce:animate-none" />
                      : way === "google" ? <GoogleMark className="size-4" /> : <ChannelLogo id="teams" className="size-4" />}
                  </span>
                  {name}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {leaves ? <LeaveAppSheet open={address !== null} onClose={() => setAddress(null)} url={address ?? window.location.href} userAgent={userAgent} copy={copy.leave} /> : null}
    </>
  );
}
