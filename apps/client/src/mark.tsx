import { cleanup, createAnimatedValue, Easing, effect, Image, reduceMotion, View, type AnimatedValue, type ImageAsset, type KeyframeValue } from "nsh";

import at from "../assets/brand/at.svg";
import atSmall from "../assets/brand/at-small.svg";
import line from "../assets/brand/line.svg";
import lineNeeds from "../assets/brand/line-needs.svg";
import linePaused from "../assets/brand/line-paused.svg";
import lineProblem from "../assets/brand/line-problem.svg";
import lineSmall from "../assets/brand/line-small.svg";
import name from "../assets/brand/name.svg";
import nameLine from "../assets/brand/name-line.svg";

/**
 * How Setall is doing, told by the line under its @ as a signature: written to its end when all is done, written again and again at
 * work, open up to the dot where the person comes in, broken, or left off. Each has a shape of its own besides its color.
 */
const LINES = {
  done: { src: lineSmall, color: "#22c777" },
  working: { src: lineSmall, color: "#22c777" },
  needs: { src: lineNeeds, color: "#f5b02e" },
  problem: { src: lineProblem, color: "#ff7468" },
  paused: { src: linePaused, color: "#8fa39c" },
};
export type Mood = keyof typeof LINES;

const DEEP = "#10231e";
const PAPER = "#f5f4f0";
/** The brand draws the mark bolder up to this size. */
const SMALL = 64;

/** Where the pen is: at -1 nothing is written, at 0 everything is, and at 1 the line has gone the way it came. */
const WRITE = { duration: 560, easing: Easing.bezier(0.5, 0, 0.15, 1) };
/** It writes, rests, and lifts off what it wrote. A line takes up the middle of a mark, so the pen starts and ends beside it. */
const AT_WORK: KeyframeValue[] = [
  { offset: 0, value: -0.8, easing: Easing.bezier(0.5, 0, 0.15, 1) }, { offset: 0.42, value: -0.2, easing: Easing.linear },
  { offset: 0.6, value: 0.2, easing: Easing.bezier(0.5, 0, 0.5, 1) }, { offset: 0.96, value: 0.8, easing: Easing.linear }, { offset: 1, value: 0.8 },
];
/** How far the line is where nothing may move. */
const HALF_WAY = -0.46;

/** A picture written from left to right: a window over it that moves with the pen while the picture in it stays. The system moves both, so it costs the app nothing. */
function Written(props: { testID?: string; src: ImageAsset; color: string; width: number; height: number; pen: AnimatedValue }) {
  const by = (width: number) => props.pen.interpolate({ inputRange: [-1, 1], outputRange: [-width, width] });
  const size = { width: props.width, height: props.height };
  return (
    <View testID={props.testID} class="absolute overflow-hidden" style={{ ...size, transform: [{ translateX: by(props.width) }] }}>
      <View style={{ transform: [{ translateX: by(-props.width) }] }}><Image src={props.src} style={{ ...size, tintColor: props.color }} /></View>
    </View>
  );
}

/** Writes once, `after` so many milliseconds. Without a time, and where nothing may move, everything is there at once. */
function createPen(after: number | undefined) {
  const pen = createAnimatedValue(after === undefined || reduceMotion() ? 0 : -1);
  if (after !== undefined && !reduceMotion()) void pen.timing(0, { ...WRITE, delay: after });
  return pen;
}

/** The line of a mark. A new mood is written like the first one. */
function Line(props: { mood: Mood; size: number; color?: string }) {
  const pen = createPen(undefined);
  let before: Mood | null = null;
  effect(() => {
    const [mood, still] = [props.mood, reduceMotion()];
    const first = before === null;
    before = mood;
    if (mood === "working") {
      if (still) pen.set(HALF_WAY);
      else void pen.keyframes(AT_WORK, { duration: 2_600, iterations: "infinite", frameRate: 30 });
    } else {
      pen.set(first || still ? 0 : -1);
      if (!first && !still) void pen.timing(0, WRITE);
    }
    cleanup(() => void pen.stop());
  });
  const src = () => props.size > SMALL && props.mood === "done" ? line : LINES[props.mood].src;
  const color = () => props.color ?? LINES[props.mood].color;
  return (
    <>
      {/* What it is writing shows faintly, so that the mark is whole at any moment. */}
      <If when={props.mood === "working"}><Image src={src()} class="absolute opacity-30" style={{ width: props.size, height: props.size, tintColor: color() }} /></If>
      <Written testID={`line-${props.mood}`} src={src()} color={color()} width={props.size} height={props.size} pen={pen} />
    </>
  );
}

/** Whether the brand's deep green is easier to read on a color than its white. */
const isLight = (color: string) => [0.3, 0.59, 0.11].reduce((sum, part, index) => sum + part * parseInt(color.slice(1 + index * 2, 3 + index * 2), 16), 0) > 90;

/**
 * Setall's mark: its @ over the line it signs with, in a circle as everywhere it speaks. `color` is for the Setall of a teammate, on a
 * tile of their color among the tiles of the services. `paper` turns the mark around for a dark page. `label` tells its mood to a screen
 * reader where no words beside it do.
 */
export function Mark(props: { size: number; mood?: Mood; color?: string; paper?: boolean; label?: string }) {
  const ink = () => props.paper || props.color && isLight(props.color) ? DEEP : PAPER;
  const borderRadius = () => props.color ? props.size * 0.27 : props.size / 2;
  return (
    <View
      accessible={Boolean(props.label)}
      role={props.label ? "image" : undefined}
      accessibilityLabel={props.label}
      accessibilityElementsHidden={!props.label}
      class="pointer-events-none"
      style={{ width: props.size, height: props.size, borderRadius: borderRadius(), backgroundColor: props.color ?? (props.paper ? PAPER : DEEP) }}
    >
      <Image src={props.size > SMALL ? at : atSmall} class="absolute" style={{ width: props.size, height: props.size, tintColor: ink() }} />
      <Line mood={props.mood ?? "done"} size={props.size} color={props.color && "#ffffff"} />
      {/* On a dark page its edge would be lost. A border of the mark itself would move what is in it. */}
      <If when={!props.paper}><View class={`absolute inset-0 dark:border ${props.color ? "border-border" : "border-[#55706a]"}`} style={{ borderRadius: borderRadius() }} /></If>
    </View>
  );
}

/** The name as the brand writes it, over its line. `light` is for the brand's own dark pages. With `after` the line is written so many milliseconds later. */
export function Wordmark(props: { width: number; light?: boolean; after?: number }) {
  const size = { width: props.width, height: Math.round(props.width * 106 / 300) };
  return (
    <View accessible role="image" accessibilityLabel="Setall" style={size}>
      <Image src={name} class={`absolute ${props.light ? "tint-[#f5f4f0]" : "tint-[#10231e] dark:tint-[#f5f4f0]"}`} style={size} />
      <Written src={nameLine} color={LINES.done.color} {...size} pen={createPen(props.after)} />
    </View>
  );
}
