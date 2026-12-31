import { OffscreenCanvas, platform, signal, windowSize } from "nsh";
import { ThemeScope, toast, Toaster, type ToastOptions } from "nsh-ui";

import { sidebarWidth } from "./chat-parts";
import { wide } from "./ui";

/** How far the notes of a computer are from the foot of its window: over the member's name and the settings, where the setup's card is. */
const FOOT = 54;
/** How far they keep from the sides of the sidebar, and what they say from their own. */
const [SIDE, PAD, GAP] = [12, 12, 8];
/** The room at each side of the word on a note's button, `px-1.5` below. */
const BUTTON = 6;
const LINES = 2;
const noteWidth = () => sidebarWidth() - 2 * SIDE;

/** How far a note keeps from the sides of a phone, and how wide it gets on a tablet. */
const [MARGIN, WIDEST] = [16, 480];

/** The same for a finger, over the foot of the page. */
function TouchNotes() {
  const width = () => `${Math.min(windowSize().width - 2 * MARGIN, WIDEST)}px`;
  return (
    <ThemeScope tokens={{ "toast-fit": 0, "toast-width": width(), "toast-max-width": width() }}>
      <Toaster offset={wide() ? { bottom: 104 } : { left: MARGIN, right: MARGIN }} timer={false} titleClass="text-[15px] leading-5" actionClass="min-h-11 bg-transparent px-2 text-[15px] text-link active:bg-muted active:text-link" />
    </ThemeScope>
  );
}

/** What the app says in passing. On a computer it stands at the foot of the sidebar, where it covers nothing that the member reads or writes. The newest one covers those before it, which come out under the pointer. */
export const Notes = () => (
  <If when={platform.desktop} else={<TouchNotes />}>
    <ThemeScope tokens={{ "toast-placement": 3, "toast-fit": 0, "toast-width": `${noteWidth()}px`, "toast-max-width": `${noteWidth()}px`, "toast-padding-x": `${PAD}px`, "toast-gap": `${GAP}px`, "toast-stack-peek": "0px" }}>
      <Toaster offset={{ left: SIDE, bottom: FOOT }} timer={false} toastClass="min-h-[66px]" titleClass="line-clamp-2" actionClass="bg-transparent px-1.5 text-link hover:bg-row-hover hover:text-link active:bg-muted active:text-link" />
    </ThemeScope>
  </If>
);

const shown = signal(0);
/** Something is said there now. */
export const noted = () => shown() > 0;

/** Says something in passing, and gives the button that was pressed once it is gone. */
export async function note(title: string, options?: ToastOptions) {
  shown.update((count) => count + 1);
  try {
    return await toast(title, options);
  } finally {
    shown.update((count) => count - 1);
  }
}

/** Says something about what has a name. When there is no room for all of the name, it ends early, and what `words` puts after it still stands there. */
export const noteOn = (words: (name: string) => string, name: string, options: ToastOptions) =>
  note(platform.desktop ? words(cut(words, name, options.action?.label ?? "")) : words(name), { ...options, accessibilityLabel: words(name) });

/** The words of a note as wide as they are drawn. */
const measured = (text: string) => {
  const context = new OffscreenCanvas(1, 1).getContext("2d");
  context.font = "500 13px Inter";
  return context.measureText(text).width;
};

/** What stays in one line: a Chinese character or a word, with what no line ends with before it and what none begins with after it, such as the end of a file's name. */
const PIECES = /[“‘(「『《（]?[\u2e80-\uffef](?:[.,:;!?…%)”’」』》）。，、：；！？][^\s\u2e80-\uffef]*)*\s*|[^\s\u2e80-\uffef]+[」』》）。，、：；！？]*\s*/g;
/** How many lines `text` takes. It goes on in the next one between those pieces, and within one that is wider than a line. */
function lines(text: string, room: number) {
  let [count, used] = [1, 0];
  for (const piece of text.match(PIECES) ?? []) {
    const width = measured(piece.trimEnd());
    if (used && used + width > room) [count, used] = [count + 1, 0];
    used += measured(piece);
    if (width > room) [count, used] = [count + Math.ceil(width / room) - 1, width % room];
  }
  return count;
}

/** The most of `name` with which the words fit beside the `button`. */
function cut(words: (name: string) => string, name: string, button: string) {
  const room = noteWidth() - 2 * (PAD + 1) - (button ? GAP + 2 * (BUTTON + 1) + measured(button) : 0);
  const fits = (some: string) => lines(words(some), room) <= LINES;
  if (fits(name)) return name;
  const signs = [...name];
  const begin = (count: number) => `${signs.slice(0, count).join("").replace(/[\s.,]+$/, "")}…`;
  let [least, most] = [1, signs.length];
  while (least < most) {
    const middle = Math.ceil((least + most) / 2);
    if (fits(begin(middle))) least = middle;
    else most = middle - 1;
  }
  return begin(least);
}
