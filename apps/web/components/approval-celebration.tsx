"use client";

import { useLayoutEffect, useRef } from "react";
import { trackProductEvent } from "@/lib/analytics/product-client";

/** Page-local motion. One visible-time clock owns the stamp, layout transforms and paper pieces. */
export function ApprovalCelebration({ visitKey }: { visitKey: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const visited = useRef<boolean | null>(null);
  const reported = useRef(false);
  useLayoutEffect(() => {
    const canvasElement = canvas.current;
    const rootElement = canvasElement?.closest<HTMLElement>(".aw-page");
    if (!rootElement || !canvasElement) return;
    const page = rootElement, surface = canvasElement;
    const lead = page.querySelector<HTMLElement>(".aw-lead")!;
    const card = page.querySelector<HTMLElement>(".aw-card")!;
    const ticket = page.querySelector<HTMLElement>(".aw-ticket")!;
    const stamp = page.querySelector<HTMLElement>(".aw-stamp")!;
    const context = surface.getContext("2d");
    if (!context) return;
    const g = context;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const key = `waka-approval-seen:${visitKey}`;
    let frame = 0, time = 0, last = 0, running = false, disposed = false, replay = false, skippedAt = 0;
    let animations: Animation[] = [];
    let width = 0, height = 0;
    let origin = { x: 0, y: 0 };
    const spot = (el: HTMLElement) => {
      const p = page.getBoundingClientRect(), r = el.getBoundingClientRect();
      return { x: r.left - p.left, y: r.top - p.top, w: r.width, h: r.height };
    };
    let seed = 731;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pieces = Array.from({ length: 150 }, (_, i) => ({ kind: i % 5, angle: (-185 + random() * 190) * Math.PI / 180, speed: 200 + random() * 1100, turn: random() * 8, scale: .8 + random() * .8, drift: random() }));
    function piece(kind: number, x: number, y: number, turn: number, scale: number) {
      g.save(); g.translate(x, y); g.rotate(turn); g.scale(scale, scale);
      g.strokeStyle = "#171911"; g.lineWidth = 1;
      g.fillStyle = kind === 1 || kind === 4 ? "#f5820f" : "#142cc6";
      if (kind === 0) {
        g.fillRect(-12, -7, 24, 14); g.fillStyle = "#fff"; g.font = "14px Georgia"; g.fillText("$", -8, 5);
        g.strokeStyle = "#fff"; g.setLineDash([2, 2]); g.beginPath(); g.moveTo(5, -6); g.lineTo(5, 6); g.stroke();
      } else if (kind === 1) {
        g.beginPath(); g.arc(0, 0, 7, 0, Math.PI * 2); g.fill(); g.stroke();
        g.fillStyle = "#142cc6"; g.beginPath(); g.ellipse(5, -8, 6, 3, -.5, 0, Math.PI * 2); g.fill();
      } else if (kind === 2) {
        g.fillStyle = "#fff";
        for (let p = 0; p < 5; p++) { g.rotate(Math.PI * 2 / 5); g.beginPath(); g.ellipse(0, -5, 3, 5, 0, 0, Math.PI * 2); g.fill(); g.stroke(); }
        g.fillStyle = "#f5820f"; g.beginPath(); g.arc(0, 0, 2.5, 0, Math.PI * 2); g.fill();
      } else if (kind === 3) {
        g.beginPath(); g.ellipse(0, 0, 11, 4, 0, 0, Math.PI * 2); g.fill(); g.stroke();
        g.strokeStyle = "#fff"; g.beginPath(); g.moveTo(-8, 0); g.lineTo(8, 0); g.stroke();
      } else { g.fillRect(-10, -2, 20, 4); }
      g.restore();
    }
    function size() {
      width = page.clientWidth; height = page.scrollHeight;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      surface.width = width * ratio; surface.height = height * ratio;
      surface.style.width = `${width}px`; surface.style.height = `${height}px`;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    function draw(final: boolean) {
      g.clearRect(0, 0, width, height);
      if (!final && time < 1090) return;
      const c = spot(card), t = spot(ticket);
      const narrow = width < 600;
      // Resting pieces sit above borders, never inside either card or on its text.
      const ledges = [{ x: c.x + 24, y: c.y - 8, w: c.w - 48 }, { x: t.x + 24, y: t.y - 8, w: Math.max(20, t.w - 180) }, { x: 20, y: height - 10, w: width - 40 }];
      const seconds = Math.max(0, time - 1090) / 1000;
      for (let i = 0; i < (narrow ? 84 : pieces.length); i++) {
        const p = pieces[i];
        const ledge = ledges[i % 3];
        const rests = i < (narrow ? 10 : 18);
        const endX = ledge.x + p.drift * ledge.w, endY = ledge.y;
        if (final) { if (rests) piece(p.kind, endX, endY, p.turn / 20, p.scale * .8); continue; }
        const speed = p.speed * (narrow ? .55 : 1);
        const flightX = origin.x + Math.cos(p.angle) * speed * (1 - Math.exp(-seconds * 2)) / 2;
        const flightY = origin.y + Math.sin(p.angle) * speed * (1 - Math.exp(-seconds * 2)) / 2 + 130 * seconds * seconds;
        const settle = Math.max(0, Math.min(1, (time - 2800) / 2200));
        const x = rests ? flightX * (1 - settle) + endX * settle : flightX;
        const y = rests ? flightY * (1 - settle) + endY * settle : flightY;
        piece(p.kind, x, y, p.turn * (1 - settle), p.scale * (narrow ? .75 : 1));
      }
    }
    function finish(reason: "played" | "input" | "return" | "reduced_motion") {
      running = false; cancelAnimationFrame(frame);
      animations.forEach(a => a.cancel()); animations = [];
      page.dataset.celebration = "end"; size(); draw(true);
      if (replay || !reported.current) {
        trackProductEvent("waka_approval_animation", { outcome: reason === "played" ? "finished" : "skipped", reason, replay });
        reported.current = true;
      }
    }
    function move(el: HTMLElement, frames: Keyframe[], duration: number, delay = 0) {
      const a = el.animate(frames.map(frame => ({ ...frame, easing: "cubic-bezier(.2,.8,.2,1)" })), { duration, delay, fill: "both", easing: "linear" });
      a.pause(); a.currentTime = 0; animations.push(a);
    }
    function tick(now: number) {
      if (!running || document.hidden) { last = 0; return; }
      if (page.contains(document.activeElement) && document.activeElement?.closest("form")) { finish("input"); return; }
      if (last) time += Math.min(now - last, 50);
      last = now;
      animations.forEach(a => { a.currentTime = time; });
      if (time < 1100) { const r = spot(stamp); origin = { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }
      if (time >= 5000) { finish("played"); return; }
      draw(false); frame = requestAnimationFrame(tick);
    }
    function play(again = false) {
      if (disposed || running || reduced.matches) return;
      replay = again; running = true; time = 0; last = 0; size();
      page.dataset.celebration = "playing";
      const r = spot(lead), h = Math.min(window.innerHeight, page.clientHeight);
      const x = (width - r.w) / 2 - r.x, y = Math.max(0, (h - r.h) / 2 - r.y);
      if (!again) {
        move(lead, [{ transform: `translate(${x}px,${y}px)` }, { transform: `translate(${x}px,${y}px)`, offset: .75 }, { transform: "none" }], 2680);
        move(card, [{ opacity: 0, transform: width > 1020 ? "translateX(48px)" : "translateY(24px)" }, { opacity: 1, transform: "none" }], 560, 2100);
      }
      move(stamp, [{ opacity: 0, transform: "rotate(22deg) scale(2.7)" }, { opacity: 1, transform: "rotate(-9deg) scale(.9)", offset: .5 }, { opacity: 1, transform: "rotate(-9deg) scale(1.06)", offset: .72 }, { opacity: 1, transform: "rotate(-9deg)" }], 420, 880);
      if (!document.hidden) frame = requestAnimationFrame(tick);
    }
    function skip() { if (running) { skippedAt = performance.now(); finish("input"); } }
    function click(event: MouseEvent) {
      if ((event.target as Element).closest(".aw-replay") && performance.now() - skippedAt > 100) play(true);
    }
    function visible() { last = 0; if (running && !document.hidden) frame = requestAnimationFrame(tick); else cancelAnimationFrame(frame); }
    function motion() { if (reduced.matches && running) finish("reduced_motion"); }
    let previousWidth = page.clientWidth;
    const observer = new ResizeObserver(() => {
      if (page.clientWidth !== previousWidth && running) finish("input");
      else if (!running) { size(); draw(true); }
      previousWidth = page.clientWidth;
    });
    let seen = visited.current ?? false;
    try {
      if (visited.current === null) seen = localStorage.getItem(key) === "1";
      localStorage.setItem(key, "1");
    } catch { /* Motion never requires storage. */ }
    visited.current = seen;
    if (seen || reduced.matches) finish(reduced.matches ? "reduced_motion" : "return");
    else if (page.contains(document.activeElement) && document.activeElement?.closest("form")) finish("input");
    else play();
    observer.observe(page);
    window.addEventListener("pointerdown", skip, true); window.addEventListener("keydown", skip, true);
    page.addEventListener("focusin", skip); page.addEventListener("click", click);
    document.addEventListener("visibilitychange", visible); reduced.addEventListener("change", motion);
    return () => {
      disposed = true; cancelAnimationFrame(frame); animations.forEach(a => a.cancel()); observer.disconnect();
      window.removeEventListener("pointerdown", skip, true); window.removeEventListener("keydown", skip, true);
      page.removeEventListener("focusin", skip); page.removeEventListener("click", click);
      document.removeEventListener("visibilitychange", visible); reduced.removeEventListener("change", motion);
    };
  }, [visitKey]);
  return <canvas ref={canvas} className="aw-pieces" aria-hidden="true" />;
}
