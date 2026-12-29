import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { UserPart } from "eve/events";
import type { SandboxSession } from "eve/sandbox";
import { shellQuote, workspaceDirectory } from "./workspace";
import { readChatFile } from "./whatsapp-files";

type Sandbox = Pick<SandboxSession, "run" | "readFile">;
const CLIP_SECONDS = 20;
const HANDLE = 1;
const MAX_SECONDS = 300;

function recordingPath(path: string) {
  if (posix.normalize(path) !== path || !/^(?:\/workspace\/\.eve\/attachments\/[0-9a-f]{16}|\/member\/workspace\/inbox\/[0-9a-f]{24})\/[^/]+\.(mp4|mov|webm)$/i.test(path)
    || /[\p{Cc}]/u.test(path)) throw new Error("Choose an attached MP4, MOV or WebM recording.");
  return path;
}

// Eve marks inline bytes and internal references unavailable to *clients*. Both are staged in the sandbox.
export function hasRecording(parts: readonly UserPart[], mounted: readonly string[]) {
  return mounted.length > 0 || parts.some(part => part.kind === "file" &&
    (part.mediaType.startsWith("video/") || /\.(mov|webm|mp4)$/i.test(part.filename ?? "")));
}

/** Eve stages the current delivery under its content digest, sanitizing its basename. */
export function attachedRecording(parts: readonly UserPart[], path: string) {
  const match = /^\/workspace\/\.eve\/attachments\/([0-9a-f]{16})\/([\w.-]+)$/i.exec(recordingPath(path));
  if (!match) return false;
  return parts.some(part => {
    if (part.kind !== "file") return false;
    const name = part.filename && posix.basename(part.filename).replace(/[^\w.-]+/g, "_");
    return name ? match[2] === name : part.mediaType.startsWith("video/") && match[2].startsWith("file-" + match[1] + ".");
  });
}

export async function resolveRecording(ctx: Parameters<typeof workspaceDirectory>[0], input: string,
  parts: readonly UserPart[], mounted: readonly string[]) {
  const relative = input.replace(/^(?:\/member)?\/workspace\//, "");
  if (relative.startsWith("inbox/")) {
    if (mounted.includes(relative) && await workspaceDirectory(ctx) === "/member/workspace") {
      return recordingPath("/member/workspace/" + relative);
    }
  } else if (attachedRecording(parts, input)) return input;
  throw new Error("Choose the recording attached to this message.");
}

// Only decode local containers. The sandbox receives no model credentials or private workspace paths.
export function extractRecording(file: string, dir: string) {
  return `set -eu
umask 077
mkdir -- ${shellQuote(dir)}
cd ${shellQuote(dir)}
file=${shellQuote(recordingPath(file))}
test "$(realpath -e -- "$file")" = "$file" && test -f "$file" && test "$(stat -c %s "$file")" -le 104857600 || exit 2
python3 - "$file" <<'PY'
import json, pathlib, subprocess, sys, wave
source = ["-v","error","-protocol_whitelist","file","-format_whitelist","mov,matroska,webm","-i",sys.argv[1]]
info = json.loads(subprocess.check_output(["ffprobe",*source,"-show_entries","format=duration:stream=codec_type","-of","json"],timeout=10))
duration = info["format"].get("duration")
if duration is None:
    # Browsers may finalize a WebM without writing a duration into its header.
    times = subprocess.check_output(["ffprobe",*source,"-show_entries","packet=pts_time,duration_time","-of","csv=p=0"],timeout=15)
    duration = max(sum(float(v) for v in row.split(b",")[:2] if v not in (b"N/A",b"")) for row in times.splitlines() if row)
seconds = float(duration)
if not 0 < seconds <= ${MAX_SECONDS} + 0.25: sys.exit(3)
tracks = [s["codec_type"] for s in info["streams"]]
if "video" not in tracks: sys.exit(4)
cmd = ["ffmpeg","-nostdin",*source,"-map","0:v:0","-t","${MAX_SECONDS}","-vf","fps=1/5:round=up,scale=min(960\\\\,iw):-2","-frames:v","60","-q:v","4","frame%d.jpg"]
if "audio" in tracks:
    cmd += ["-map","0:a:0","-t","${MAX_SECONDS}","-af","aresample=async=1:first_pts=0","-ac","1","-ar","16000","-c:a","pcm_s16le","audio.wav"]
subprocess.run(cmd,check=True,timeout=90)
if "audio" in tracks:
    # One second on either side keeps the complete word when a rule straddles the cut.
    with wave.open("audio.wav", "rb") as audio:
        rate = audio.getframerate()
        step = rate * ${CLIP_SECONDS}
        pad = rate * ${HANDLE}
        total = audio.getnframes()
        for index, start in enumerate(range(0,total,step)):
            left = max(0,start-pad)
            right = min(total,start+step+pad)
            audio.setpos(left)
            with wave.open(f"part{index}.wav","wb") as part:
                part.setparams(audio.getparams())
                part.writeframes(audio.readframes(right-left))
            if right == total: break
    pathlib.Path("audio.wav").unlink()
print(len(list(pathlib.Path(".").glob("frame*.jpg"))),len(list(pathlib.Path(".").glob("part*.wav"))))
PY`;
}

export async function withRecording<T>(sandbox: Sandbox, path: string, signal: AbortSignal, consume: (media: {
  frames: Uint8Array[]; parts: number; audio: (i: number) => Promise<Uint8Array>;
}) => Promise<T>) {
  const dir = "/tmp/lesson-" + randomUUID();
  const command = extractRecording(path, dir);
  try {
    const result = await sandbox.run({ command, signal });
    if (result.exitCode === 3) throw new Error("Trim the recording to five minutes or less.");
    const [count, parts] = result.stdout.trim().split(" ").map(Number);
    if (result.exitCode || !Number.isInteger(count) || count < 1 || count > 60 ||
      !Number.isInteger(parts) || parts < 0 || parts > 16) throw new Error("Could not read this recording. Try an MP4, MOV or WebM under 100 MB.");
    const frames: Uint8Array[] = [];
    for (let i = 1; i <= count; i++) frames.push(await readChatFile(sandbox, dir + "/frame" + i + ".jpg", signal, 600_000));
    return await consume({ frames, parts, audio: i => readChatFile(sandbox, dir + "/part" + i + ".wav", signal, 800_000) });
  } finally {
    await Promise.resolve(sandbox.run({ command: "rm -rf -- " + shellQuote(dir) })).catch(() => {});
  }
}

export function recordingTimestamp(seconds: number) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

export function timedSpeech(index: number, result: { text: string; segments?: { startSecond: number; text: string }[] } | null) {
  const offset = Math.max(0, index * CLIP_SECONDS - HANDLE);
  if (!result) return [recordingTimestamp(offset) + ": transcription unavailable"];
  if (!result.text) return [];
  const timed = result.segments?.filter(s => Number.isFinite(s.startSecond) && s.startSecond >= 0 && s.startSecond <= CLIP_SECONDS + 2 * HANDLE);
  if (timed?.length && timed.map(s => s.text).join("").replace(/\s/g, "") === result.text.replace(/\s/g, "")) {
    return timed.map(s => recordingTimestamp(offset + s.startSecond) + ": " + s.text);
  }
  return [recordingTimestamp(offset) + ": " + result.text];
}
