import { batch, cleanup, colorScheme, keymap, platform, signal, Text, View, WebView } from "nsh";
import { t } from "nsh/i18n";
import { AppSettings, Haptics } from "nsh/mobile";

import { Round } from "./chat-parts";
import { sendRecording, serverUrl } from "./session";
import { Chip, dense } from "./ui";

/** What the server accepts: 16 kHz mono 16-bit audio, at most two minutes of it (apps/web/lib/api/voice-input.ts). */
const RATE = 16_000;
const BYTES_PER_SECOND = RATE * 2;
const MAX_SECONDS = 120;
/** A tap by mistake leaves less than this, and no words. */
const MIN_BYTES = BYTES_PER_SECOND * 0.4;
/** The loudest moment of a silent room or a muted microphone stays below this. Speech models make up words for those. */
const AUDIBLE = 0.01;

/** `denied`: the person or the system does not let the app listen. `silent`: there was sound and no words. */
type Problem = "denied" | "no_microphone" | "microphone" | "silent" | "failed" | "no_credits";
type Phase = "starting" | "recording" | "writing" | Problem;

/** The colors `link` and `card` of theme.json, for the page. Android gives a page without a background a white one. */
const COLORS = { light: ["#1029d6", "#ffffff"], dark: ["#8c9bff", "#1a1a1a"] } as const;

/**
 * The microphone is a web page's: every platform's web engine records, so the client needs no native code of its own. The page
 * draws what it hears and hands the sound over ten times a second, so nothing is lost with the page.
 */
const page = ([ink, paper]: readonly [string, string]) => `<!doctype html><meta name="viewport" content="width=device-width">
<style>html,body{margin:0;height:100%;overflow:hidden;background:${paper}}canvas{width:100%;height:100%;display:block}</style><canvas></canvas>
<script>
const post = (message) => window.nsh.postMessage(JSON.stringify(message));
const canvas = document.querySelector("canvas"), pen = canvas.getContext("2d"), levels = [];
function draw() {
  const scale = devicePixelRatio, width = innerWidth, height = innerHeight;
  canvas.width = width * scale; canvas.height = height * scale;
  pen.scale(scale, scale); pen.fillStyle = "${ink}";
  const count = Math.floor(width / 6);
  for (let i = 0; i < count; i++) {
    const level = levels[levels.length - count + i] || 0, tall = Math.max(3, Math.min(1, Math.sqrt(level) * 1.4) * height * 0.8);
    pen.globalAlpha = level ? 1 : 0.25;
    pen.beginPath(); pen.roundRect(i * 6, (height - tall) / 2, 3, tall, 1.5); pen.fill();
  }
}
const tap = \`registerProcessor("tap", class extends AudioWorkletProcessor {
  sound = new Int16Array(${RATE / 10}); at = 0;
  process([[samples]]) {
    for (const sample of samples || []) {
      this.sound[this.at++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.at === this.sound.length) { this.port.postMessage(this.sound.slice()); this.at = 0; }
    }
    return true;
  }
})\`;
(async () => {
  draw();
  // Without a microphone WebKit on a Mac asks nobody and never answers.
  if (!(await navigator.mediaDevices.enumerateDevices()).some(({ kind }) => kind === "audioinput")) return post({ error: "NotFoundError" });
  // Everything is ready before the microphone opens, so the first word is not lost.
  const context = new AudioContext({ sampleRate: ${RATE} });
  await context.audioWorklet.addModule(URL.createObjectURL(new Blob([tap], { type: "text/javascript" })));
  const node = new AudioWorkletNode(context, "tap", { numberOfOutputs: 0 });
  node.port.onmessage = ({ data }) => {
    const level = data.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0) / 32767;
    levels.push(level); draw();
    post({ level, sound: btoa(String.fromCharCode(...new Uint8Array(data.buffer))) });
  };
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  context.createMediaStreamSource(stream).connect(node);
  await context.resume();
  // A phone call or another app took the microphone.
  stream.getAudioTracks()[0].onended = () => post({ ended: true });
})().catch((error) => post({ error: error.name }));
</script>`;

function wav(sound: Buffer[]) {
  const body = Buffer.concat(sound);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + body.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(BYTES_PER_SECOND, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(body.length, 40);
  return Buffer.concat([head, body]);
}

/** Speaking instead of typing: the words go to `onWords`, and never out on their own. */
export function createVoice(onWords: (words: string) => void) {
  const phase = signal<Phase | null>(null);
  const seconds = signal(0);
  let sound: Buffer[] = [];
  let size = 0;
  let audible = false;
  let request: AbortController | null = null;

  function start() {
    Haptics.impact("light");
    sound = [];
    size = 0;
    audible = false;
    batch(() => { seconds.set(0); phase.set("starting"); });
  }

  function hear(message: string) {
    if (phase() !== "starting" && phase() !== "recording") return;
    const heard = JSON.parse(message) as { sound?: string; level?: number; ended?: boolean; error?: string };
    if (heard.error) return fail(heard.error === "NotAllowedError" ? "denied" : heard.error === "NotFoundError" ? "no_microphone" : "microphone");
    if (heard.ended) return finish();
    const piece = Buffer.from(heard.sound ?? "", "base64");
    sound.push(piece);
    size += piece.length;
    audible ||= (heard.level ?? 0) > AUDIBLE;
    batch(() => { phase.set("recording"); seconds.set(Math.floor(size / BYTES_PER_SECOND)); });
    if (seconds() >= MAX_SECONDS) finish();
  }

  function fail(problem: Problem) {
    Haptics.notification("error");
    phase.set(problem);
  }

  function finish() {
    if (size < MIN_BYTES) return cancel();
    if (!audible) return fail("silent");
    Haptics.impact("light");
    void write();
  }

  /** The recording stays until its words are here, so a failure costs a second try and not a second telling. */
  async function write() {
    phase.set("writing");
    const current = request = new AbortController();
    const words = await sendRecording(wav(sound), current.signal).catch(() => undefined);
    if (current.signal.aborted) return;
    if (words === undefined) return fail("failed");
    if (words === null) return fail("no_credits");
    if (!words) return fail("silent");
    sound = [];
    phase.set(null);
    onWords(words);
  }

  function cancel() {
    request?.abort();
    sound = [];
    phase.set(null);
  }

  cleanup(cancel);
  return { phase, seconds, start, hear, fail, finish, write, cancel };
}

export type Voice = ReturnType<typeof createVoice>;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** What the composer shows while the person speaks and until the words are there. */
export function VoiceBar(props: { voice: Voice }) {
  const { phase, seconds, start, hear, fail, finish, write, cancel } = props.voice;
  const listening = () => phase() === "starting" || phase() === "recording";
  const settings = signal(false);
  // The microphone goes with this view, so leaving for another list ends the recording.
  cleanup(() => { if (listening()) finish(); });
  void AppSettings.available().then((can) => settings.set(can));
  // The keys of what is on screen: a panel or a menu over it takes them first.
  if (platform.desktop) {
    keymap.bind("escape", cancel);
    keymap.bind("enter", () => { if (phase() === "recording") finish(); });
  }
  return (
    <View testID="voice" class={`flex-1 flex-row items-center gap-1 ${dense() ? "min-h-9" : "min-h-[46px]"}`}>
      <Round icon="x" label={t("voice.cancel")} keys="escape" onPress={cancel} />
      <If
        when={listening()}
        else={
          <If
            when={phase() === "writing"}
            else={
              <>
                <Text role="alert" class={`shrink flex-1 px-2 py-1.5 leading-5 text-foreground ${dense() ? "text-sm" : "text-[15px]"}`}>{t(`voice.${phase() as Problem}`)}</Text>
                <If when={phase() === "failed" || phase() === "no_credits"}><Chip solid label={t("common.retry")} onPress={() => void write()} /></If>
                <If when={phase() === "silent" || phase() === "microphone"}><Chip solid label={t("voice.again")} onPress={start} /></If>
                <If when={phase() === "denied" && settings()}><Chip solid label={t("voice.settings")} onPress={() => void AppSettings.open()} /></If>
              </>
            }
          >
            <Text accessibilityLiveRegion="polite" class={`shrink flex-1 px-2 text-muted-foreground ${dense() ? "text-[15px]" : "text-base"}`}>{t("voice.writing")}</Text>
          </If>
        }
      >
        <WebView
          html={page(COLORS[colorScheme()])}
          // A page records only on a secure origin, which HTML without an address is not.
          baseUrl={serverUrl("/")}
          incognito
          scrollable={false}
          accessibilityElementsHidden
          class="pointer-events-none h-9 flex-1 bg-transparent"
          onMessage={({ data }) => hear(data)}
          onError={() => fail("microphone")}
        />
        <Text accessibilityLabel={t("voice.listening")} class={`w-12 pr-2 text-right text-muted-foreground ${dense() ? "text-[13px]" : "text-[15px]"}`} style={{ fontVariant: ["tabular-nums"] }}>{clock(seconds())}</Text>
        <Round icon="check" label={t("voice.done")} keys="enter" look="solid" disabled={phase() !== "recording"} onPress={finish} />
      </If>
    </View>
  );
}
