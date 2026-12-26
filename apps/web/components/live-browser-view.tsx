"use client";

import * as React from "react";
import { ClipboardPaste, Keyboard, LoaderCircle, MonitorX } from "lucide-react";
import { toast } from "sonner";

import { STATUS_ACTION_CLASS, StatusPage } from "@/components/status-page";
import { buttonVariants, Button } from "@/components/ui/button";
import { WakaMark } from "@/components/waka-mark";
import { useLocale } from "@/lib/i18n";
import { cn } from "cn";
import Link from "next/link";

type Message =
  | { type: "frame"; seq: number; data: string; metadata: { deviceWidth: number; deviceHeight: number } }
  | { type: "url"; url: string }
  | { type: "dialog"; kind: string; message: string; value?: string }
  | { type: "control"; person: boolean; you: boolean };

const RETRY_MS = 2_000, STARTING_MS = 60_000;
/** Always in the text field, so a phone's keyboard can delete something and we notice. */
const SENTINEL = "\u200b\u200b";
const BUTTONS = ["left", "middle", "right"];

/**
 * The website as Waka's browser shows it. The person it works for can watch, or take control to sign in there. Frames,
 * clicks and keys go straight between this page and the browser's sandbox; Waka's server only hands out the ticket.
 */
export function LiveBrowserView({ sessionId, chat }: { sessionId: string; chat: string }) {
  const { t } = useLocale();
  const says = t("browserSays");
  const api = `/api/browser/${encodeURIComponent(sessionId)}`;
  const socket = React.useRef<WebSocket | null>(null);
  const image = React.useRef<HTMLImageElement>(null);
  const area = React.useRef<HTMLDivElement>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const size = React.useRef({ width: 1280, height: 720 });
  const seq = React.useRef(0);
  const givenBack = React.useRef(() => {});
  const [state, setState] = React.useState<"connecting" | "live" | "closed">("connecting");
  const [site, setSite] = React.useState("");
  const [reason, setReason] = React.useState<string | null>(null);
  const [mine, setMine] = React.useState(false);
  const [mayStay, setMayStay] = React.useState(false);
  /** The site the box was ticked for. On any other site it is not ticked. */
  const [stay, setStay] = React.useState("");
  const [taking, setTaking] = React.useState(false);
  const [handedBack, setHandedBack] = React.useState(false);
  const height = useVisibleHeight();

  const send = React.useCallback((message: object) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  }, []);
  const post = React.useCallback((action: "watch" | "done" | "skipped") => fetch(api, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }),
  }), [api]);
  const room = () => ({ width: area.current?.clientWidth ?? 1280, height: area.current?.clientHeight ?? 720 });

  React.useEffect(() => {
    let stopped = false, timer: number | undefined;
    // The chat links here as soon as Waka starts a browser, a little before there is something to show.
    let startingUntil = new URLSearchParams(window.location.search).has("starting") ? Date.now() + STARTING_MS : 0;
    async function connect() {
      let response: Response | null = null;
      try { response = await post("watch"); } catch { /* offline: try again */ }
      if (stopped) return;
      if (response?.status === 404 && Date.now() > startingUntil) return setState("closed");
      if (!response?.ok) return void (timer = window.setTimeout(connect, RETRY_MS));
      const { address, ticket, reason: why, keep } = await response.json() as { address: string; ticket: string; reason: string | null; keep: boolean };
      if (stopped) return;
      setReason(why);
      setMayStay(keep);
      const next = socket.current = new WebSocket(address, ["waka", ticket]);
      next.onopen = () => { startingUntil = 0; if (why !== null) { setTaking(true); send({ type: "take", ...room() }); } };
      next.onmessage = ({ data }) => {
        const message = JSON.parse(data as string) as Message;
        if (message.type === "frame") {
          seq.current = message.seq;
          size.current = { width: message.metadata.deviceWidth, height: message.metadata.deviceHeight };
          if (image.current) image.current.src = `data:image/jpeg;base64,${message.data}`;
          setState("live");
        } else if (message.type === "url") {
          setSite(URL.parse(message.url)?.host ?? "");
        } else if (message.type === "dialog") {
          // The picture does not show a website's own dialog, so the person's browser asks instead.
          const text = `${says}\n\n${message.message}`;
          const value = message.kind === "prompt" ? window.prompt(text, message.value) : window.confirm(text) ? "" : null;
          send({ type: "dialog", ok: value !== null, value });
        } else {
          setMine(message.you);
          if (message.you) {
            setTaking(false);
            setHandedBack(false);
          }
          if (!message.person) givenBack.current();
        }
      };
      next.onclose = () => {
        if (stopped) return;
        setMine(false);
        setTaking(false);
        setState("connecting");
        timer = window.setTimeout(connect, RETRY_MS);
      };
    }
    void connect();
    return () => { stopped = true; window.clearTimeout(timer); socket.current?.close(); };
  }, [post, send, says]);

  // The website gets the room there is here, also when a phone turns or opens its keyboard.
  React.useEffect(() => {
    if (!mine || !area.current) return;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => send({ type: "resize", ...room() }), 200);
    });
    observer.observe(area.current);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [mine, send]);

  async function finish(action: "done" | "skipped") {
    const asked = reason !== null;
    const keep = action === "done" && site && stay === site ? site : undefined;
    const back = new Promise<void>(resolve => { givenBack.current = resolve; window.setTimeout(resolve, 5_000); });
    send({ type: "release", keep });
    setReason(null);
    setStay("");
    // The browser has noted what to keep before Waka goes on.
    if (keep) await back;
    const answer = await post(action).then(response => response.json() as Promise<{ waited?: boolean }>).catch(() => null);
    if (asked && !answer?.waited) toast.error(t("browserLate"));
    // Only now can the page be closed: closing it earlier could lose the answer.
    else setHandedBack(true);
  }

  const point = (event: { clientX: number; clientY: number }) => {
    const box = image.current!.getBoundingClientRect();
    return { x: Math.round((event.clientX - box.left) * size.current.width / box.width), y: Math.round((event.clientY - box.top) * size.current.height / box.height) };
  };
  const mouse = (eventType: string, event: React.MouseEvent) => {
    if (eventType === "mousePressed") {
      // Keeps the focus in the text field, so what is typed next goes to the website.
      event.preventDefault();
      if (matchMedia("(pointer: fine)").matches) field.current?.focus({ preventScroll: true });
    }
    const moving = eventType === "mouseMoved";
    send({ type: "input_mouse", eventType, ...point(event), button: moving ? (event.buttons & 1 ? "left" : "none") : BUTTONS[event.button] ?? "left", buttons: event.buttons, clickCount: moving ? 0 : event.detail || 1 });
  };
  const wheel = (event: { clientX: number; clientY: number }, deltaX: number, deltaY: number) =>
    send({ type: "input_mouse", eventType: "mouseWheel", ...point(event), deltaX, deltaY });
  const finger = React.useRef<React.Touch | null>(null);

  const key = (name: string, more: object = {}) => {
    send({ type: "input_keyboard", eventType: "keyDown", key: name, ...more });
    send({ type: "input_keyboard", eventType: "keyUp", key: name });
  };
  const type = (text: string) => {
    for (const char of text) {
      if (char === "\n") key("Enter", { text: "\r" });
      else if (char.charCodeAt(0) < 128) key(char, { text: char });
      else send({ type: "input_keyboard", eventType: "char", text: char });
    }
  };
  const readField = (element: HTMLTextAreaElement) => {
    const text = element.value.replaceAll("\u200b", "");
    if (text) type(text);
    else if (element.value.length < SENTINEL.length) key("Backspace");
    element.value = SENTINEL;
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    // Leaves the website, so the keyboard is not caught in it.
    if (event.key === "Escape") return field.current?.blur();
    const command = (event.ctrlKey || event.metaKey) && /^[azx]$/.test(event.key);
    if (!command && !/^(Enter|Tab|Backspace|Delete|Home|End|Page(Up|Down)|Arrow\w+)$/.test(event.key)) return;
    event.preventDefault();
    key(event.key, {
      code: event.code, windowsVirtualKeyCode: event.keyCode, modifiers: command ? 2 : event.shiftKey ? 8 : 0, ...(event.key === "Enter" && { text: "\r" }),
    });
  };

  if (state === "closed") {
    return (
      <StatusPage
        illustration={<span className="flex size-20 items-center justify-center rounded-full bg-muted text-muted-foreground"><MonitorX className="size-9" strokeWidth={1.5} /></span>}
        title={t("browserClosed")}
        description={t("browserClosedHint")}
      >
        <Link href={chat} className={cn(buttonVariants({ variant: "outline" }), STATUS_ACTION_CLASS)}>{t("navChat")}</Link>
      </StatusPage>
    );
  }
  return (
    <div className="fixed inset-x-0 top-0 flex flex-col bg-background text-foreground" style={{ height }}>
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 border-b border-border bg-card px-3 py-2 sm:px-4">
        <WakaMark className="size-6 max-sm:hidden" />
        <div className="min-w-0 flex-1 max-sm:contents">
          <h1 className="min-w-0 truncate text-sm font-semibold max-sm:flex-1">{site || t("browserTitle")}</h1>
          <p role="status" className="text-xs text-muted-foreground max-sm:order-1 max-sm:mt-1.5 max-sm:basis-full max-sm:text-sm">
            {handedBack && !mine ? t("browserHandedBack") : state === "connecting" ? t("browserConnecting") : mine ? reason ?? t("browserYours") : t("browserWatching")}
          </p>
        </div>
        {mine ? (
          <>
            <div className="flex pointer-fine:hidden">
              <Button variant="ghost" size="icon-lg" aria-label={t("browserKeyboard")} onClick={() => field.current?.focus({ preventScroll: true })}><Keyboard className="size-5" /></Button>
              <Button variant="ghost" size="icon-lg" aria-label={t("browserPaste")} onClick={() => void navigator.clipboard.readText().then(type, () => {})}><ClipboardPaste className="size-5" /></Button>
            </div>
            {reason !== null ? <Button variant="outline" onClick={() => void finish("skipped")}>{t("browserSkip")}</Button> : null}
            <Button onClick={() => void finish("done")}>{t("browserDone")}</Button>
            {mayStay && site ? (
              <div className="order-2 flex basis-full flex-wrap items-center gap-x-3 text-xs text-muted-foreground mt-1.5 sm:pl-9">
                <label className="flex min-w-0 items-center gap-2 text-sm text-foreground pointer-coarse:min-h-11">
                  <input type="checkbox" className="size-4 shrink-0 accent-primary" aria-describedby="browser-stay" checked={stay === site} onChange={event => setStay(event.target.checked ? site : "")} />
                  <span className="min-w-0 break-words">{t("browserStay", { site })}</span>
                </label>
                <span id="browser-stay">{t("browserStayHint")}</span>
              </div>
            ) : null}
          </>
        ) : (
          <Button variant={handedBack ? "outline" : "default"} disabled={state !== "live"} onClick={() => { setTaking(true); send({ type: "take", ...room() }); }}>
            {taking ? <LoaderCircle className="animate-spin" /> : null}{t("browserTake")}
          </Button>
        )}
      </header>
      <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:-outline-offset-2 has-[textarea:focus-visible]:outline-ring">
        {/* eslint-disable-next-line @next/next/no-img-element -- frames of a live view */}
        <img
          ref={image}
          alt={t("browserPicture")}
          draggable={false}
          className={cn("max-h-full max-w-full touch-none select-none", state === "connecting" && "opacity-50", !mine && "pointer-events-none")}
          onLoad={() => send({ type: "ack", seq: seq.current })}
          onMouseDown={event => mouse("mousePressed", event)}
          onMouseUp={event => mouse("mouseReleased", event)}
          onMouseMove={event => mouse("mouseMoved", event)}
          onContextMenu={event => event.preventDefault()}
          onWheel={event => wheel(event, event.deltaX, event.deltaY)}
          onTouchStart={event => { finger.current = event.touches[0] ?? null; }}
          onTouchMove={event => {
            const now = event.touches[0], before = finger.current;
            if (!now || !before) return;
            wheel(now, before.clientX - now.clientX, before.clientY - now.clientY);
            finger.current = now;
          }}
        />
        {mine ? (
          <textarea
            ref={field}
            aria-label={t("browserType")}
            defaultValue={SENTINEL}
            autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false}
            className="absolute bottom-0 left-0 size-px resize-none opacity-0"
            onKeyDown={onKeyDown}
            onInput={event => { if (!(event.nativeEvent as InputEvent).isComposing) readField(event.currentTarget); }}
            onCompositionEnd={event => readField(event.currentTarget)}
          />
        ) : null}
        {state === "connecting" ? <LoaderCircle aria-hidden className="absolute size-6 animate-spin text-muted-foreground" /> : null}
      </div>
    </div>
  );
}

/** The part of the window a phone's keyboard leaves free. */
function useVisibleHeight() {
  return React.useSyncExternalStore(onChange => {
    window.visualViewport?.addEventListener("resize", onChange);
    return () => window.visualViewport?.removeEventListener("resize", onChange);
  }, () => window.visualViewport ? `${Math.round(window.visualViewport.height)}px` : "100dvh", () => "100dvh");
}
