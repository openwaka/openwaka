import { batch, cleanup, Image, platform, Scroll, signal, Text, View, type JSX, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator, dismissToast, Spinner } from "nsh-ui";

import type { WorkspaceEntry, WorkspaceListing } from "../../../packages/protocol/src/api";
import { chatMediaType } from "../../../packages/protocol/src/chat-media";
import { ReaderHead } from "./docs";
import { isPicture } from "./files";
import { note, noteOn } from "./notes";
import { PartIcon, Segments, type PartIconName } from "./page-parts";
import { dateText, named, Nothing, small, WaitingRows } from "./places-ui";
import { createPull } from "./pull";
import { bring, createSaving, type Device, type Missing } from "./saving";
import { api, language, online, teamPath } from "./session";
import { Blank, Card, dense, divided, FOCUS_IN, Icon, IconButton, Page, pageWidth, RIPPLE, ROW, TAGGED_ROW, takeKeys, TextButton, Trouble, wide, type Back } from "./ui";

type Space = "team" | "personal";
/** What has been read of a folder, and how far down it the member was. */
type Read = WorkspaceListing & { at: number };

/** The two folders at the top, by the name that Setall writes in chat. */
const FOLDERS: Record<string, { name: () => string; about: () => string }> = {
  inbox: { name: () => t("files.received"), about: () => t("files.received_about") },
  outputs: { name: () => t("files.made"), about: () => t("files.made_about") },
};
/** An open folder by its name. `folder` is its path, empty at the top. */
export const folderName = (folder: string) => folder ? FOLDERS[folder]?.name() ?? folder.split("/").at(-1)! : t("nav.files");
const spaceName = (space: Space) => t(space === "team" ? "files.team" : "files.personal");

/** The entries that one read of an ordinary folder brings at most. */
const AT_ONCE = 100;

const lostText = (lost: Missing) => t(({ offline: "files.offline", gone: "files.gone", failed: "files.lost", unsaved: "files.unsaved", full: "files.full", moved: "files.moved", unrevealed: "files.unrevealed" } as const)[lost]);
/** Each system has a name of its own for where its files are. */
const showText = () => t(platform.os === "macos" ? "files.show_finder" : "files.show_folder");

/** The messages about files that show. */
const told = new Set<string>();
/** They name files of one team, so they go when the member moves to another one. */
export const forgetTold = () => told.forEach((id) => dismissToast(id));

/** Says how a file ended whose page the member has left. What stands on its row says it otherwise. */
async function tell(name: string, show: (() => Promise<Missing | null>) | null) {
  const id = crypto.randomUUID();
  told.add(id);
  const said = show
    ? noteOn((name) => t("files.kept", { name }), name, { id, action: { id: "show", label: showText() }, duration: 8_000 })
    : noteOn((name) => t("files.left", { name }), name, { id, kind: "error" });
  const { action } = await said;
  told.delete(id);
  const lost = action === "show" && await show?.();
  if (lost) void note(lostText(lost), { kind: "error" });
}

/** One visit to the files, from the moment the member comes until they go elsewhere. The way back shows at once what was there. */
export function createVisit(device?: Device) {
  /** The pages that are open. */
  let open = 0;
  return {
    space: signal<Space>("team"),
    /** By space and folder, so that what only the member sees never stands under the team's name. */
    folders: signal<Record<string, Read>>({}),
    saving: createSaving(() => open > 0, (name, show) => void tell(name, show), device),
    enter: () => { open++; cleanup(() => { open--; }); },
    /** The path of the folder or picture that was opened last. Whoever opened it with the keyboard has the keyboard there, and on its row when they come back. */
    opened: "",
  };
}
export type Visit = ReturnType<typeof createVisit>;

/** A picture of an open folder, and where the server has it. */
export type OpenPicture = { folder: string; name: string; path: string; size: number | null; updatedAt: string | null };

const sizeText = (bytes: number) => {
  const [value, unit] = bytes < 1024 ? [bytes, "B"] : bytes < 1024 ** 2 ? [bytes / 1024, "KB"] : [bytes / 1024 ** 2, "MB"];
  return `${value.toLocaleString(language(), { maximumFractionDigits: 1 })} ${unit}`;
};
const about = ({ size, updatedAt }: Pick<WorkspaceEntry, "size" | "updatedAt">) => [size !== null && sizeText(size), updatedAt && dateText(updatedAt)].filter(Boolean).join(" · ");

/**
 * The largest picture that the app shows. The page holds all of the file for as long as it is open, and beside it the pixels, of which
 * even a small file can have many. A larger one is saved like any other file.
 */
const SHOWN = 8 * 1024 * 1024;
/** A folder, or a picture that the app shows by itself. */
const opensHere = ({ kind, name, size }: WorkspaceEntry) => kind === "directory" || isPicture(name) && (size ?? 0) <= SHOWN;
/** Two files of a folder may have the same name. */
const idOf = ({ kind, name, path }: WorkspaceEntry) => `${kind}/${path ?? name}`;
const iconOf = ({ kind, name }: WorkspaceEntry): PartIconName => {
  const media = chatMediaType(name)?.kind;
  return kind === "directory" ? "folder" : media === "image" ? "image" : media === "video" ? "play" : "fileText";
};

const Kind = (props: { icon: PartIconName }) => <View accessibilityElementsHidden class="h-9 w-9 items-center justify-center rounded-lg bg-muted"><PartIcon name={props.icon} size={18} class="tint-muted-foreground" /></View>;
const sides = () => dense() || wide() ? "px-5" : "px-4";

/** One of the two folders at the top, which says what is in it. */
const TopFolder = (props: { name: string; at: number; ref: (row: ViewRef) => void; onPress: () => void }) => (
  <Button ref={props.ref} testID="folder-row" accessibilityLabel={folderName(props.name)} accessibilityHint={FOLDERS[props.name]?.about()} onPress={props.onPress} android={RIPPLE} class={`${dense() ? TAGGED_ROW : "min-h-[62px]"} flex-row items-center gap-3.5 py-2.5 active:bg-muted hover:bg-row-hover ${FOCUS_IN} ${sides()} ${divided(props.at)}`}>
    <Kind icon="folder" />
    <View class="min-w-0 shrink flex-1">
      <Text class={`text-foreground ${named()}`}>{folderName(props.name)}<Text class={`font-normal text-muted-foreground ${dense() ? "text-xs" : "text-[13px]"}`}>{`  ${props.name}`}</Text></Text>
      <If when={FOLDERS[props.name]}>{(folder) => <Text class={`text-pretty text-muted-foreground ${small()}`}>{folder().about()}</Text>}</If>
    </View>
    <Icon name="chevronRight" size={dense() ? 16 : 18} class="tint-muted-foreground" />
  </Button>
);

/** That a file is on its way, and how much of it has come. A screen reader says the first when it begins, and not each hundredth. */
const Coming = (props: { part: number }) => (
  <View class="flex-row gap-1.5">
    <Text role="status" class={`text-muted-foreground ${small()}`}>{t("files.downloading")}</Text>
    <If when={props.part}><Text class={`tabular-nums text-muted-foreground ${small()}`}>{props.part.toLocaleString(language(), { style: "percent" })}</Text></If>
  </View>
);

/** That a file is on this computer, and the way to it. No phone has this, whose screen readers would not reach a button in the button that a row is. It is as tall as a line of small words. */
const Saved = (props: { name: string; onShow: () => void }) => (
  <View class="-my-px flex-row items-center gap-2.5">
    <Text role="status" class={`text-muted-foreground ${small()}`}>{t("files.saved")}</Text>
    <TextButton label={showText()} about={props.name} onPress={props.onShow} />
  </View>
);

/** What went wrong with a file, and the way on. */
const Lost = (props: { why: Missing; name: string; class: string; onSave: () => void; onShow: () => void; onRefresh?: () => void }) => {
  const act = () => props.why === "gone" ? props.onRefresh : props.why === "unrevealed" ? props.onShow : props.onSave;
  return (
    <View testID="lost" class={`flex-row flex-wrap items-center gap-x-3 gap-y-1 ${props.class}`}>
      <Trouble text={lostText(props.why)} class="shrink" />
      <If when={act()}>{(press) => <TextButton label={t(props.why === "gone" ? "files.refresh" : props.why === "moved" ? "files.again" : "common.retry")} about={props.name} onPress={() => press()()} />}</If>
    </View>
  );
};

/** What went wrong with a file that is in this state. */
const lostIn = (state: ReturnType<Visit["saving"]["at"]>) => state === "busy" || state === "done" ? null : state;

/** A folder or a file. What went wrong with a file stands under its name, with the way to try again. */
function EntryRow(props: { entry: WorkspaceEntry; at: number; keeps: boolean; state: ReturnType<Visit["saving"]["at"]>; part: number; ref: (row: ViewRef) => void; onPress: () => void; onShow: () => void; onRefresh: () => void }) {
  const folder = () => props.entry.kind === "directory";
  const opens = () => opensHere(props.entry);
  const roomy = () => pageWidth() >= 640;
  /** What happens to it now stands in place of what it is, so that no row grows and pushes the others down. */
  const either = (what: () => JSX.Element) => (
    <If when={props.state === "done"} else={<If when={props.state === "busy"} else={what()}><Coming part={props.part} /></If>}>
      <Saved name={props.entry.name} onShow={props.onShow} />
    </If>
  );
  const hint = () => opens() ? undefined : t(!props.keeps ? "nav.on_web" : platform.desktop ? "files.download" : "files.share");
  return (
    <View testID={folder() ? "folder-row" : "file-row"} class={divided(props.at)}>
      <Button ref={props.ref} accessibilityHint={hint()} accessibilityState={{ busy: props.state === "busy" }} onPress={props.onPress} android={RIPPLE} class={`${dense() ? ROW : "min-h-[62px]"} py-2.5 flex-row items-center gap-3.5 active:bg-muted hover:bg-row-hover ${FOCUS_IN} ${sides()}`}>
        <Kind icon={iconOf(props.entry)} />
        <View class="min-w-0 shrink flex-1">
          <Text class={`line-clamp-2 text-foreground ${named()}`}>{props.entry.name}</Text>
          <If when={!roomy()}>{either(() => <If when={about(props.entry)}>{(text) => <Text class={`text-muted-foreground ${small()}`}>{text()}</Text>}</If>)}</If>
        </View>
        <If when={roomy() && !folder()}>
          <View class="w-[222px] flex-row justify-end gap-3.5">
            {either(() => (
              <>
                <Text class={`flex-1 text-right tabular-nums text-muted-foreground ${small()}`}>{props.entry.size === null ? "" : sizeText(props.entry.size)}</Text>
                <Text class={`w-32 text-right tabular-nums text-muted-foreground ${small()}`}>{props.entry.updatedAt ? dateText(props.entry.updatedAt) : ""}</Text>
              </>
            ))}
          </View>
        </If>
        <If when={props.state === "busy"} else={<PartIcon name={props.state === "done" ? "check" : opens() ? "chevronRight" : props.keeps ? "download" : "arrowUpRight"} size={dense() ? 16 : 18} class={props.state === "done" ? "tint-link" : "tint-muted-foreground"} />}>
          <View accessibilityElementsHidden><Spinner class={`${dense() ? "size-4" : "size-[18px]"} text-muted-foreground`} /></View>
        </If>
      </Button>
      <If when={lostIn(props.state)}>
        {(why) => <Lost why={why()} name={props.entry.name} class={`${roomy() ? "-mt-2.5" : "-mt-1"} pb-3 ${dense() || wide() ? "pl-[70px] pr-5" : "pl-[66px] pr-4"}`} onSave={props.onPress} onShow={props.onShow} onRefresh={props.onRefresh} />}
      </If>
    </View>
  );
}

/** Where the member is, with a way to every folder above it. */
function Crumbs(props: { space: Space; folder: string; ref: (back: ViewRef) => void; onUp: (folder: string) => void }) {
  const parts = () => props.folder.split("/");
  const upTo = (count: number) => parts().slice(0, count).join("/");
  return (
    <View testID="crumbs" class="flex-row items-start gap-1.5">
      <IconButton ref={props.ref} icon="arrowLeft" label={t("common.back")} size={16} tint="tint-muted-foreground" class={dense() ? "-ml-1 h-6 w-6 rounded-sm" : "-ml-3"} onPress={() => props.onUp(upTo(parts().length - 1))} />
      <Breadcrumb accessibilityLabel={t("files.folders")} class={`shrink ${dense() ? "pt-0.5" : "self-center"}`}>
        <BreadcrumbList>
          <BreadcrumbItem><BreadcrumbLink onPress={() => props.onUp("")}>{spaceName(props.space)}</BreadcrumbLink></BreadcrumbItem>
          <Each of={parts()}>
            {(_, index) => (
              <>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <If when={index() < parts().length - 1} else={<BreadcrumbPage>{folderName(upTo(index() + 1))}</BreadcrumbPage>}>
                    <BreadcrumbLink onPress={() => props.onUp(upTo(index() + 1))}>{folderName(upTo(index() + 1))}</BreadcrumbLink>
                  </If>
                </BreadcrumbItem>
              </>
            )}
          </Each>
        </BreadcrumbList>
      </Breadcrumb>
    </View>
  );
}

/** A folder of the team's files, or of those that only the member sees. A phone shows it over the folder that it is in. */
export function FilesPage(props: { visit: Visit; folder: string; back: Back | null; onOpen: (folder: string) => void; onUp: (folder: string) => void; onPicture: (picture: OpenPicture) => void }) {
  const { visit, folder } = props;
  const { space, folders, saving } = visit;
  visit.enter();
  const top = !folder;
  const key = () => `${space()}/${folder}`;
  const list = () => folders()[key()];
  const lost = signal<Missing | null>(null);
  /** Reads what follows the entries that are shown. */
  const more = signal(false);
  let [reading, closed] = [0, false];
  /** The part that was asked for last, which another try asks for again. */
  let asked: string | undefined;
  cleanup(() => { closed = true; });
  /** Where the keyboard goes as the page opens: to the way back, or to what the member comes back from. */
  let from: string | null = visit.opened;
  const pathOf = (name: string) => folder ? `${folder}/${name}` : name;
  const bindBack = (back: ViewRef) => { if (from === folder) takeKeys(back); };
  const bindRow = (name: string) => (row: ViewRef) => {
    if (!`${from}/`.startsWith(`${pathOf(name)}/`)) return;
    from = null;
    takeKeys(row);
  };

  const query = (path: string) => new URLSearchParams({ space: space(), path });
  const under = (name?: string) => ["workspace", folder, name].filter(Boolean).join("/");

  /** Reads the folder, or what comes after `next` in it. Gives whether it came. With `quiet` the page does not say that it did not. */
  async function read(next?: string, quiet = false): Promise<boolean> {
    const [mine, into, params] = [++reading, key(), query(under())];
    asked = next;
    if (next) params.set("cursor", next);
    batch(() => { lost.set(null); more.set(Boolean(next)); });
    const response = await teamPath(`workspace-files?${params}`).then((path) => api(path)).catch(() => null);
    const page = response?.ok ? await response.json().catch(() => null) as WorkspaceListing | null : null;
    // The member looks at the other files by now.
    if (closed || mine !== reading) return true;
    if (!page) {
      batch(() => { more.set(false); if (!quiet) lost.set(!online() ? "offline" : response?.status === 404 ? "gone" : "failed"); });
      return false;
    }
    const before = next ? list()?.entries ?? [] : [];
    const known = new Set(before.map(idOf));
    const entries = [...before, ...page.entries.filter((entry) => !known.has(idOf(entry)))];
    // Each part has its folders first, and so has the whole.
    entries.sort((one, other) => Number(other.kind === "directory") - Number(one.kind === "directory"));
    batch(() => { more.set(false); folders.update((all) => ({ ...all, [into]: { ...page, entries, at: all[into]?.at ?? 0 } })); });
    // The server gives a part without anything to show, so that it need not go through all of a large folder at once.
    if (page.next && entries.length === before.length) return read(page.next, quiet);
    return true;
  }
  const onward = () => { const next = list()?.next; if (next && !more() && !lost()) void read(next); };
  /** Shows what was read before, and reads it again unless the member had more of it than one read brings. */
  const show = () => { if (!list() || list()!.entries.length <= AT_ONCE) void read(undefined, Boolean(list())); };
  show();
  let missed = false;
  const pull = createPull(async () => { missed = !await read(undefined, Boolean(list())) && Boolean(list()); }, () => missed);

  function turn(to: Space) {
    if (to === space()) return;
    from = null;
    visit.opened = "";
    batch(() => { space.set(to); lost.set(null); more.set(false); });
    if (top) show();
    else props.onUp("");
  }
  /** Where the server has a file. */
  const address = ({ path, name }: WorkspaceEntry) => `workspace-files/download?${query(under(path ?? name))}`;
  function press(entry: WorkspaceEntry) {
    const opens = opensHere(entry);
    if (opens) visit.opened = pathOf(entry.name);
    if (entry.kind === "directory") return props.onOpen(pathOf(entry.name));
    if (opens) return props.onPicture({ folder, name: entry.name, path: address(entry), size: entry.size, updatedAt: entry.updatedAt });
    void saving.save(address(entry), entry.name, entry.size);
  }
  const refresh = (entry: WorkspaceEntry) => { saving.forget(address(entry)); void read(); };

  const spaces = () => <Segments label={t("nav.files")} items={(["team", "personal"] as const).map((value) => ({ value, text: spaceName(value) }))} value={space()} onChange={turn} />;
  const failure = () => t(lost() === "offline" ? "files.offline" : lost() === "gone" ? "files.closed" : "common.load_failed");
  /** A wide window stays the same page from folder to folder, and says over the list where the member is. */
  const phone = () => !wide() && !top;
  return (
    <Page
      testID="files" back={wide() ? null : props.back} title={phone() ? folderName(folder) : t("nav.files")} note={phone() ? spaceName(space()) : t("files.about")} pull={pull} onEnd={onward}
      from={list()?.at} onScroll={(y) => { const now = list(); if (now) now.at = y; }}
      bar={phone() ? undefined : <View class="gap-3">{spaces()}<If when={!top}><Crumbs space={space()} folder={folder} ref={bindBack} onUp={props.onUp} /></If></View>}
    >
      <View class={dense() ? "pt-1" : phone() ? "pt-4" : ""}>
        <If when={list()} else={<If when={!lost()}><WaitingRows rows={top ? 2 : 4} tagged={top} /></If>}>
          {(now) => (
            <If when={now().available} else={<Nothing title={t("files.no_storage")} about={t("files.no_storage_about")} />}>
              <If when={now().entries.length} else={<If when={!lost()}><Nothing title={t("files.empty")} about={t(folder.split("/")[0] === "inbox" ? "files.received_about" : "files.empty_about")} /></If>}>
                <Card>
                  <Each of={now().entries} key={idOf}>
                    {(entry, index) => (
                      <If when={top} else={<EntryRow ref={bindRow(entry().name)} entry={entry()} at={index()} keeps={saving.keeps(entry().size)} state={saving.at(address(entry()))} part={saving.part(address(entry()))} onPress={() => press(entry())} onShow={() => void saving.show(address(entry()))} onRefresh={() => refresh(entry())} />}>
                        <TopFolder ref={bindRow(entry().name)} name={entry().name} at={index()} onPress={() => press(entry())} />
                      </If>
                    )}
                  </Each>
                </Card>
              </If>
            </If>
          )}
        </If>
        <If when={more()}><View testID="more" class="items-center pt-5"><Spinner class="text-muted-foreground" /></View></If>
        <If when={lost()}><View class={list() ? "pt-3" : ""}><Nothing text={failure()} onRetry={() => void read(asked)} /></View></If>
      </View>
    </Page>
  );
}

/** One picture, as large as the page. Two fingers bring it nearer. */
export function PicturePage(props: { visit: Visit; picture: OpenPicture; back: Back }) {
  const { path, name, size } = props.picture;
  const { saving } = props.visit;
  props.visit.enter();
  const shown = signal<{ bytes: Blob; src: string; width: number; height: number } | null>(null);
  const lost = signal<Missing | "unshown" | null>(null);
  const room = signal({ width: 0, height: 0 });
  let closed = false;
  cleanup(() => { closed = true; if (shown()) URL.revokeObjectURL(shown()!.src); });
  async function read() {
    lost.set(null);
    const bytes = await bring(path, () => !closed);
    if (closed || !bytes) return;
    if (typeof bytes === "string") return lost.set(bytes);
    const src = URL.createObjectURL(bytes);
    const drawn = await Image.getSize(src).catch(() => null);
    if (drawn && !closed) return shown.set({ bytes, src, ...drawn });
    URL.revokeObjectURL(src);
    if (!closed) lost.set("unshown");
  }
  void read();
  const state = () => saving.at(path);
  const save = () => void saving.save(path, name, size, shown()?.bytes);
  const show = () => void saving.show(path);
  return (
    <View testID="picture" class="flex-1 bg-background">
      <ReaderHead
        ref={takeKeys} back={props.back} title={name} note={about(props.picture)} news={state() === "done" ? <Saved name={name} onShow={show} /> : undefined}
        action={t(platform.desktop || !saving.keeps(size) ? "files.download" : "files.share")} busy={state() === "busy"} onAction={save}
      />
      <If when={lostIn(state())}>{(why) => <Lost why={why()} name={name} class="justify-center px-5 pt-3" onSave={save} onShow={show} />}</If>
      <If
        when={shown()}
        else={
          <View class="flex-1 items-center justify-center">
            <If when={lost()} else={<Spinner size="lg" class="text-muted-foreground" />}>
              {(why) => { const reason = why(); return <Blank text={reason === "unshown" ? t("files.unshown") : reason === "failed" ? t("common.load_failed") : lostText(reason)} onRetry={reason === "unshown" ? undefined : () => void read()} />; }}
            </If>
          </View>
        }
      >
        {(picture) => {
          const scale = () => Math.min(1, room().width / picture().width, room().height / picture().height);
          return (
            <View class="w-full max-w-[1016px] flex-1 self-center p-5">
              <Scroll class="flex-1" contentClass="min-h-full items-center justify-center" maximumZoomScale={4} centerContent scrollbar={false} onLayout={({ bounds }) => room.set({ width: bounds.size.width, height: bounds.size.height })}>
                <Image accessibilityLabel={name} src={picture().src} class="rounded-lg" style={{ width: picture().width * scale(), height: picture().height * scale() }} />
              </Scroll>
            </View>
          );
        }}
      </If>
    </View>
  );
}
