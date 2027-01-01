import { mount, platform, signal, Text, View } from "nsh";
import { Button } from "nsh/base";

import { Notes } from "./src/notes";
import { forgetShared, type Device } from "./src/saving";
import { forgetSession, loadMe, me, switchTeam, token } from "./src/session";
import { createUploads, Tray } from "./src/uploads";
import { createVisit, FilesPage, forgetTold, PicturePage, type OpenPicture } from "./src/workspace-files";

const refuse = (code: string) => Object.assign(new Error(code), { code });
const SHARED = "${cacheDir}/shared";
/** A path as a test can know it: without the folder of all that a phone hands on, and with `own` for the one that a file has there. */
const brief = (path: string) => path.replace(`${SHARED}/`, "").replace(/^[0-9a-f-]{36}/, "own");

/**
 * The files on a device that a test can use. For `sales.csv` the person closes the save dialog once, then picks a place where nothing can be
 * written, a good one, and closes it again. Any other file goes to a folder by the first word of its name: nothing fits into `full`, and the
 * file manager cannot show what is in `deep`. A phone has one share sheet at a time, which closes after a moment, and the app that got the
 * file reads it later. An earlier version of the app has left `old.pdf` there. After "Hold" the dialog and the disk wait for "Go on", and
 * after "Hold folders" only a new folder does. The member may be in another team by then. "Other team" goes there and back, "Sign in again" ends the session and begins another, and
 * "Start over" is what the app does with the next team. "Stored" names what is on the disk, "Tidy" empties it, and "Away" leaves the files,
 * and comes back to them. A file that is dropped goes to the message that the person writes, whose files stand below.
 */
function Files() {
  token.set("first");
  const said = signal("nothing");
  const shared = signal<string[]>([]);
  let sheet = false;
  const away = signal(false);
  const picture = signal<OpenPicture | null>(null);
  const places = [null, "/locked/sales.csv", "/desk/sales.csv", null];
  /** What is on the disk by its path, null for a folder. */
  const disk = new Map<string, string | null>(platform.desktop ? [] : [[SHARED, null], [`${SHARED}/old.pdf`, "old"]]);
  const inside = (folder: string) => [...disk.keys()].filter((path) => path.startsWith(`${folder}/`));
  /** Fails as the system does when there is no folder at a path. */
  const folderAt = (path: string) => { if (disk.get(path) !== null) throw refuse(disk.has(path) ? "ENOTDIR" : "ENOENT"); };
  let writing = false;
  let [held, release] = [Promise.resolve(), () => {}];
  let foldersOnly = false;
  const hold = (only: boolean) => { foldersOnly = only; held = new Promise((resolve) => { release = resolve; }); };
  const device: Device = {
    ask: async (name) => { said.set(`asked for ${name}`); await held; return name === "sales.csv" ? places.shift() ?? null : `/${name.split(" ")[0]}/${name}`; },
    disk: {
      mkdir: async (path) => { if (foldersOnly) await held; disk.set(path, null); said.set(`made ${brief(path)}`); },
      readdir: async (path) => { folderAt(path); return inside(path).map((at) => at.slice(path.length + 1)).filter((name) => !name.includes("/")); },
      rmdir: async (path) => { folderAt(path); if (inside(path).length) throw refuse("ENOTEMPTY"); disk.delete(path); },
      unlink: async (path) => { if (!disk.get(path)) throw refuse(disk.has(path) ? "EPERM" : "ENOENT"); disk.delete(path); said.set(`removed ${brief(path)}`); },
      writeFile: async (path, bytes) => {
        if (path.startsWith("/locked")) throw refuse("EACCES");
        // NSH refuses what it cannot hold beside the file that it still writes.
        if (writing) throw refuse("ERR_NSH_QUOTA_EXCEEDED");
        writing = true;
        await new Promise((resolve) => setTimeout(resolve, 100));
        await held;
        writing = false;
        if (!platform.desktop) folderAt(path.slice(0, path.lastIndexOf("/")));
        disk.set(path, new TextDecoder().decode(bytes));
        if (/\/full[^/]*$/.test(path)) throw refuse("ENOSPC");
        said.set(`wrote ${brief(path)}: ${disk.get(path)}`);
      },
    },
    reveal: async (path) => {
      if (!disk.has(path)) throw refuse("ENOENT");
      if (path.startsWith("/deep")) throw new Error("The path is too long");
      said.set(`showed ${path}`);
    },
    share: () => ({
      show: async ({ files }) => {
        const path = files![0]!;
        if (sheet) throw new Error("Another sheet is open");
        sheet = true;
        await new Promise((resolve) => setTimeout(resolve, 300));
        sheet = false;
        setTimeout(() => shared.update((all) => [...all, `shared ${path.split("/").at(-1)}: ${disk.get(path)}`]), 300);
        return { action: "shared", target: null };
      },
    }),
  };
  const visit = createVisit(device);
  const uploads = createUploads();
  async function signInAgain() {
    await forgetSession();
    token.set("second");
    await loadMe();
  }
  const Do = (props: { name: string; onPress: () => void }) => <Button accessibilityLabel={props.name} onPress={props.onPress}><Text>{props.name}</Text></Button>;
  return (
    <View testID="device" class="flex-1" onFileDrop={({ uris }) => void uploads.open(uris)}>
      <If when={!away()}>
        <If when={picture()} else={<FilesPage visit={visit} folder="outputs" back={null} onOpen={() => null} onUp={() => null} onPicture={picture.set} />}>
          {(open) => <PicturePage visit={visit} picture={open()} back={{ label: "Back", onPress: () => picture.set(null) }} />}
        </If>
      </If>
      <Text>{`in ${me()?.orgId} as ${token()}`}</Text>
      <Text>{said()}</Text>
      <Text>{shared().join("; ")}</Text>
      <View class="flex-row flex-wrap gap-3">
        <Do name="Hold" onPress={() => hold(false)} />
        <Do name="Hold folders" onPress={() => hold(true)} />
        <Do name="Go on" onPress={() => release()} />
        <Do name="Other team" onPress={() => void switchTeam(me()!.orgId === "org" ? "two" : "org")} />
        <Do name="Sign in again" onPress={() => void signInAgain()} />
        <Do name="Start over" onPress={() => { forgetTold(); void forgetShared(device.disk); }} />
        <Do name="Stored" onPress={() => said.set(`stored ${[...disk].filter(([path]) => path !== SHARED).map(([path, content]) => brief(path) + (content === null ? "/" : "")).join(", ") || "nothing"}`)} />
        <Do name="Tidy" onPress={() => disk.clear()} />
        <Do name="Away" onPress={() => away.update((now) => !now)} />
      </View>
      <Tray uploads={uploads} />
      <Notes />
    </View>
  );
}

mount(() => <Files />);
