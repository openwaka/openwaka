import { batch, cleanup, effect, Image, Picker, platform, Scroll, signal, Text, View } from "nsh";
import { Button, Menu, MenuItem } from "nsh/base";
import { t } from "nsh/i18n";
import { AppSettings, Haptics } from "nsh/mobile";
import type { CameraModule } from "nsh-extra";
import { Progress, Spinner } from "nsh-ui";
import { readFile } from "fs/promises";
import { basename } from "path";
import { fileURLToPath } from "url";

import {
  CHAT_UPLOAD_MAX_BYTES, CHAT_UPLOAD_MAX_FILES, CHAT_UPLOAD_PART_BYTES, ChatUploadFailed, uploadChatFile, type ChatUpload,
} from "../../../packages/protocol/src/chat-upload-limits";
import { Round, round } from "./chat-parts";
import { asFile, isPicture, kindText } from "./files";
import { api, me, serverUrl, teamPath } from "./session";
import { dense, Icon, IconButton, menuBox, menuRow, TextButton, type IconName } from "./ui";

/** Why a file cannot go with the message. `unread`: this device did not give its bytes. */
type Problem = ChatUploadFailed["reason"] | "unread";

/**
 * A file of the message that the person writes. It goes to the server at once, and the message then only names it. `done` is how
 * much of it the server has, from 0 to 1, and stays out for a file that goes there in one piece.
 */
export type Upload = { id: string; name: string; file: File | null; phase: "uploading" | "ready" | Problem; done?: number; stored?: ChatUpload };

/** The model sees pictures up to 3 MiB, and a phone's photos are larger. At this size they fit, and small print stays readable. */
const PHOTO = { maxDimension: 3072, quality: 0.8 };

/** What the person can add: a photo they take now, those they have, or files. */
export type Source = "camera" | "photos" | "files";
const SOURCES: Record<Source, IconName> = { camera: "camera", photos: "image", files: "fileText" };

/** The system's camera. Only the apps for phones are built with it (nsh.json), and a simulator has none. */
const linked = signal<CameraModule | null>(null);
void import("nsh-extra").then(async ({ Camera }) => { if (await Camera.available()) linked.set(Camera); }, () => null);

export function createUploads(camera: () => Pick<CameraModule, "takePhoto"> | null = linked) {
  const items = signal<Upload[]>([]);
  /** Why no photo came from the camera. `denied`: only the system's settings can allow it again. */
  const blind = signal<"denied" | "failed" | null>(null);
  /** Files that no longer fitted into the message. It waits until the person agrees to go without them. */
  const skipped = signal(0);
  const running = new Map<string, AbortController>();
  let closed = false;

  /** Puts files into the message, as many as it still takes. */
  function put(files: Upload[]) {
    const taken = files.slice(0, CHAT_UPLOAD_MAX_FILES - items().length);
    batch(() => {
      items.update((all) => [...all, ...taken]);
      skipped.update((count) => count + files.length - taken.length);
    });
    return taken;
  }

  async function upload({ id, file }: Upload) {
    if (!file) return;
    const request = new AbortController();
    running.set(id, request);
    const turn = (to: Partial<Upload>) => items.update((all) => all.map((item) => item.id === id ? { ...item, ...to } : item));
    const parts = Math.ceil(file.size / CHAT_UPLOAD_PART_BYTES);
    turn({ phase: "uploading", done: parts > 1 ? 0 : undefined });
    /** A large file goes there part by part, and each one that arrived says how far it is. */
    const send = async (path: string, init?: Parameters<typeof api>[1]) => {
      const response = await api(path, init);
      if (response.ok && parts > 1) turn({ done: (Number(new URL(path, serverUrl("/")).searchParams.get("part")) + 1) / parts });
      return response;
    };
    try {
      turn({ phase: "ready", stored: await uploadChatFile(me()!.orgId!, file, { id, signal: request.signal, fetch: send as typeof fetch }) });
    } catch (error) {
      if (request.signal.aborted) return;
      Haptics.notification("error");
      turn({ phase: error instanceof ChatUploadFailed ? error.reason : "failed" });
    } finally {
      running.delete(id);
    }
  }

  /** Adds what the person picked, pasted or dropped. A file without its bytes was larger than a message takes, unless `missing` says otherwise. */
  function add(files: { name: string; file: File | null }[], missing: Problem = "too_large") {
    if (closed) return;
    for (const item of put(files.map(({ name, file }) => ({ id: crypto.randomUUID(), name, file, phase: file ? "uploading" : missing })))) void upload(item);
  }

  /** Adds files by the addresses that a file manager gives. NSH holds the bytes of 64 MiB at a time, so they are read one after another. */
  async function open(uris: string[]) {
    for (const uri of uris) {
      const path = fileURLToPath(uri);
      const name = basename(path);
      const bytes = items().length < CHAT_UPLOAD_MAX_FILES ? await readFile(path).catch(() => null) : null;
      add([{ name, file: bytes && new File([bytes], name) }], "unread");
    }
  }

  async function shoot() {
    try {
      const photo = await camera()?.takePhoto(PHOTO);
      if (photo) add([{ name: photo.file.name, file: photo.file }]);
    } catch (error) {
      if (!closed) blind.set((error as { code?: string }).code === "EACCES" ? "denied" : "failed");
    }
  }

  /** The picker of photos stops at the limit by itself. That of files would leave out the rest without a word. */
  async function pick(kind: Source) {
    blind.set(null);
    if (kind === "camera") return shoot();
    add(await (kind === "files"
      ? Picker.pickFiles({ multiple: true, maxSize: CHAT_UPLOAD_MAX_BYTES })
      : Picker.pickImages({ multiple: true, limit: CHAT_UPLOAD_MAX_FILES - items().length, ...PHOTO }).then((photos) => photos.map(({ file }) => ({ name: file.name, file })))
    ).catch(() => []));
  }

  /** The server would keep the parts of a large file for a while. */
  function cancel({ id, file, stored }: Upload) {
    running.get(id)?.abort();
    if (!stored && file && file.size > CHAT_UPLOAD_PART_BYTES) void teamPath(`uploads?upload=${id}`).then((path) => api(path, { method: "DELETE" })).catch(() => null);
  }
  function remove(gone: Upload) {
    cancel(gone);
    items.update((all) => all.filter(({ id }) => id !== gone.id));
  }
  cleanup(() => {
    closed = true;
    items().forEach(cancel);
  });

  return {
    items, skipped, blind, camera, put, add, open, pick, remove, retry: upload,
    /** Something would be left behind if the message went now. */
    blocked: () => skipped() > 0 || items().some(({ phase }) => phase !== "ready"),
    clear: () => batch(() => { items.set([]); blind.set(null); }),
  };
}

export type Uploads = ReturnType<typeof createUploads>;

/** The way to add files. A phone keeps its photos apart from its files and can take a new one, so there it asks which. */
export function AttachButton(props: { uploads: Uploads; onPick: (kind: Source) => void }) {
  const full = () => props.uploads.items().length >= CHAT_UPLOAD_MAX_FILES;
  if (platform.desktop) return <Round icon="paperclip" label={t("chat.attach")} disabled={full()} onPress={() => props.onPick("files")} />;
  // Not the system's menu (`MenuButton`): while nothing has the focus, an iPhone's keyboard comes up over it, and nobody can reach the items (longbridge/nsh#7850).
  return (
    <Menu
      presentation="popover"
      placement="top"
      offset={14}
      popupClass={menuBox()}
      trigger={
        <Button testID="attach" accessibilityLabel={t("chat.attach")} disabled={full()} class={`items-center justify-center rounded-full active:opacity-60 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-link ${round()}`}>
          <Icon name="paperclip" size={22} class="tint-muted-foreground" />
        </Button>
      }
    >
      <Each of={(Object.keys(SOURCES) as Source[]).filter((kind) => kind !== "camera" || props.uploads.camera())}>
        {(kind) => <MenuItem onSelect={() => props.onPick(kind())} class={menuRow()}><Icon name={SOURCES[kind()]} size={20} class="tint-foreground" /><Text class="text-[17px] text-foreground">{t(`chat.${kind()}`)}</Text></MenuItem>}
      </Each>
    </Menu>
  );
}

function FileChip(props: { item: Upload; uploads: Uploads }) {
  const { name, file } = props.item;
  const src = file && isPicture(name) ? URL.createObjectURL(file) : null;
  if (src) cleanup(() => URL.revokeObjectURL(src));
  const phase = () => props.item.phase;
  const uploading = () => phase() === "uploading";
  return (
    <View testID="upload" class={`flex-row items-center overflow-hidden border bg-card p-1.5 ${dense() ? "rounded-lg" : "rounded-[18px] pr-0"} ${isWrong(props.item) ? "border-destructive/50" : "border-border"}`}>
      <View class={`items-center justify-center overflow-hidden bg-muted ${thumb()} ${dense() ? "rounded-sm" : "rounded-[12px]"}`}>
        <If when={src} else={<If when={!uploading()}><Icon name="fileText" class="tint-link" /></If>}>
          {(shown) => <Image src={shown()} class={`object-cover ${thumb()} ${uploading() ? "opacity-40" : ""}`} />}
        </If>
        <If when={uploading()}><View class="absolute inset-0 items-center justify-center"><Spinner class="text-foreground" /></View></If>
      </View>
      <View class="max-w-48 pl-2.5">
        <Text class={`truncate font-medium leading-5 text-foreground ${dense() ? "text-[13px]" : "text-[15px]"}`}>{name}</Text>
        <If when={phase() === "ready" ? kindText(asFile("", name)) : t(`upload.${phase() as "uploading" | Problem}`)}>
          {(text) => <Text role={isWrong(props.item) ? "alert" : undefined} class={`${dense() ? "text-xs leading-4" : "text-[13px] leading-[17px]"} ${isWrong(props.item) ? "text-destructive" : "text-muted-foreground"}`}>{text()}</Text>}
        </If>
      </View>
      <If when={uploading() && props.item.done !== undefined}>
        <Progress value={Math.round((props.item.done ?? 0) * 100)} accessibilityLabel={name} class="absolute inset-x-0 bottom-0" trackClass="h-0.5 rounded-none" />
      </If>
      <If when={file && ["failed", "quota"].includes(phase())}><IconButton icon="retry" size={19} label={t("upload.retry", { name })} onPress={() => void props.uploads.retry(props.item)} class={dense() ? "ml-1" : "-mr-2"} /></If>
      <IconButton icon="x" size={19} label={t("upload.remove", { name })} onPress={() => props.uploads.remove(props.item)} tint="tint-muted-foreground" />
    </View>
  );
}

/** The size of a file's picture. */
const thumb = () => dense() ? "h-9 w-9" : "h-11 w-11";
const isWrong = ({ phase }: Upload) => phase !== "uploading" && phase !== "ready";

/** The files of the message, above its words. What went wrong comes first, because the message waits for it. */
export function Tray(props: { uploads: Uploads }) {
  const { items, skipped, blind, pick } = props.uploads;
  const settings = signal(false);
  effect(() => { if (blind() === "denied") void AppSettings.available().then((can) => settings.set(can)); });
  return (
    <>
      <If when={items().length}>
        <Scroll horizontal class={`overflow-hidden ${dense() ? "rounded-t-2xl" : "rounded-t-[28px]"}`} contentClass={`flex-row gap-2 ${dense() ? "px-2 pt-2" : "px-2.5 pt-2.5"}`} keyboardShouldPersistTaps="handled">
          <Each of={[...items().filter(isWrong), ...items().filter((item) => !isWrong(item))]} key={(item) => item.id}>{(item) => <FileChip item={item()} uploads={props.uploads} />}</Each>
        </Scroll>
      </If>
      <If when={skipped()}>
        <View class="flex-row items-center gap-4 px-4 pt-3">
          <Text role="alert" class={`shrink flex-1 leading-5 text-destructive ${dense() ? "text-[13px]" : "text-sm"}`}>{t("upload.skipped", { most: CHAT_UPLOAD_MAX_FILES, count: skipped() })}</Text>
          <TextButton label={t("upload.go_on")} onPress={() => skipped.set(0)} />
        </View>
      </If>
      <If when={blind()}>
        {(why) => (
          <View class="flex-row items-center gap-4 px-4 pt-3">
            <Text role="alert" class="shrink flex-1 text-sm leading-5 text-destructive">{t(why() === "denied" ? "upload.camera_denied" : "upload.camera_failed")}</Text>
            <If when={why() === "failed"} else={<If when={settings()}><TextButton label={t("voice.settings")} onPress={() => { blind.set(null); void AppSettings.open(); }} /></If>}>
              <TextButton label={t("common.retry")} onPress={() => void pick("camera")} />
            </If>
          </View>
        )}
      </If>
    </>
  );
}
