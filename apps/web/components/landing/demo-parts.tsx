import type * as React from "react";
import type { DemoFile, DemoMessage, DemoScene } from "@/components/landing/copy";

/**
 * What every app skin of the homepage demo gets from HomeDemo: its own copy, the selected scene, and which of that
 * scene's messages have played. `live` is false while another app's tab is open: the skin then lays out its selected
 * scene in full, only to keep the window's height.
 */
export type SkinProps<C> = {
  copy: C;
  scene: number;
  live: boolean;
  shown: ReadonlySet<number>;
  pick: (index: number) => void;
};

/**
 * Every scene of one app in a single grid cell, so the conversation keeps the height of the tallest scene and the page
 * never moves. Scenes not selected and messages not played yet are only hidden. `item` styles a message's row (Slack
 * indents thread replies); `render` draws the message itself.
 */
export function SceneStack({
  scenes,
  scene,
  live,
  shown,
  className,
  item,
  render,
}: {
  scenes: readonly DemoScene[];
  scene: number;
  live: boolean;
  shown: ReadonlySet<number>;
  className: string;
  item?: (message: DemoMessage, index: number) => string;
  /** `answered` is true once the next message is on screen (always, when the scene is not playing). */
  render: (message: DemoMessage, index: number, scene: DemoScene, answered: boolean) => React.ReactNode;
}) {
  return (
    <div className="grid min-w-0">
      {scenes.map((s, sceneIndex) => {
        const active = sceneIndex === scene;
        const playing = active && live;
        return (
          <ol key={s.chat} aria-hidden={active ? undefined : true} className={`col-start-1 row-start-1 m-0 flex min-w-0 list-none flex-col p-0 ${className} ${active ? "" : "invisible"}`}>
            {s.messages.map((message, index) => {
              const visible = !playing || shown.has(index);
              return (
                <li key={index} className={`flex min-w-0 ${item?.(message, index) ?? ""} ${playing && visible ? "channel-msg-in" : ""} ${visible ? "" : "invisible"}`}>
                  {render(message, index, s, !playing || shown.has(index + 1))}
                </li>
              );
            })}
          </ol>
        );
      })}
    </div>
  );
}

/**
 * Brings the selected chip into its row when the demo moves on to a scene whose chip is past the row's edge. It scrolls
 * the row sideways and never the page. The row is not laid out on a desktop, where the sidebar lists the scenes.
 */
function keepChipInView(chip: HTMLButtonElement | null) {
  const row = chip?.parentElement;
  if (!chip || !row || row.clientWidth === 0) return;
  const edge = 16;
  const box = chip.getBoundingClientRect();
  const frame = row.getBoundingClientRect();
  const move = box.left - edge < frame.left ? box.left - edge - frame.left : box.right + edge > frame.right ? box.right + edge - frame.right : 0;
  if (move !== 0) row.scrollBy({ left: move, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

/** On a phone the sidebar is hidden; its scenes become a row of chips above the conversation. */
export function SceneChips({
  scenes,
  scene,
  pick,
  name = (s) => s.chat,
  active,
}: {
  scenes: readonly DemoScene[];
  scene: number;
  pick: (index: number) => void;
  name?: (scene: DemoScene) => string;
  /** Classes of the selected chip, in the app's own selection colour. */
  active: string;
}) {
  return (
    <div className="flex gap-2 overflow-x-auto border-b border-[#EDEDED] bg-white px-4 py-2.5 md:hidden">
      {scenes.map((s, index) => (
        <button
          key={s.chat}
          ref={index === scene ? keepChipInView : undefined}
          type="button"
          aria-pressed={index === scene}
          onClick={() => pick(index)}
          className={`h-8 shrink-0 rounded-full border px-3 text-[13px] transition-colors ${index === scene ? `font-semibold ${active}` : "border-[#D6D6D6] bg-white text-[#5E5E5E]"}`}
        >
          {name(s)}
        </button>
      ))}
    </div>
  );
}

const FILE_COLOR: Record<DemoFile["type"], string> = { sheet: "#1F8F63", doc: "#2B6CD4", pdf: "#E5484D" };
/** What each kind of file shows on its page: a spreadsheet's grid, a document's lines of text. */
const FILE_MARK: Partial<Record<DemoFile["type"], string>> = { sheet: "M6 15h16v12H6zM6 19h16M6 23h16M12 15v12", doc: "M6 16h16M6 20h16M6 24h10" };

/** A spreadsheet, document or PDF icon, as the chat apps draw a file. */
export function FileIcon({ type, className = "h-[34px] w-7" }: { type: DemoFile["type"]; className?: string }) {
  const mark = FILE_MARK[type];
  return (
    <svg aria-hidden viewBox="0 0 28 34" className={`shrink-0 ${className}`}>
      <path d="M0 0h19l9 9v25H0z" fill={FILE_COLOR[type]} />
      <path d="M19 0v9h9z" fill="#FFFFFF" fillOpacity="0.45" />
      {mark ? <path d={mark} fill="none" stroke="#FFFFFF" strokeWidth="1.5" /> : null}
    </svg>
  );
}

/** A file's extension in capitals, as WhatsApp and Telegram label a document ("XLSX · 18 KB"). */
export function fileKind(file: DemoFile): string {
  return file.name.split(".").at(-1)!.toUpperCase();
}

/** The last message with text, for the chat lists' previews. */
export function lastText(scene: DemoScene): { text: string; time: string } {
  const last = scene.messages.findLast((message) => message.kind === "person" || message.kind === "waka");
  return last ? { text: last.text, time: last.time } : { text: "", time: "" };
}
