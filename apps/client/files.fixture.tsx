import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";

import { Notes } from "./src/notes";
import { me } from "./src/session";
import { createVisit, FilesPage, forgetTold, PicturePage, type OpenPicture } from "./src/workspace-files";

const refuse = (code: string) => Object.assign(new Error(code), { code });

/**
 * The files on a device that a test can use. For `sales.csv` the person closes the save dialog once, then picks a place where nothing can be
 * written, a good one, and closes it again. Any other file goes to a folder by the first word of its name: nothing fits into `full`, and the
 * file manager cannot show what is in `deep`. A phone has one share sheet at a time, which closes after a moment, and the app that got the
 * file reads it later. After "Hold" the dialog and the disk wait for "Go on", and the member may be in another team by then. "Start over" is
 * what the app does with the next team. "Stored" names what is on the disk, "Tidy" empties it, and "Away" leaves the files, and comes back
 * to them.
 */
function Files() {
  const said = signal("nothing");
  const shared = signal<string[]>([]);
  let sheet = false;
  const away = signal(false);
  const picture = signal<OpenPicture | null>(null);
  const places = [null, "/locked/sales.csv", "/desk/sales.csv", null];
  const disk = new Map<string, string>();
  let writing = false;
  let [held, release] = [Promise.resolve(), () => {}];
  const hold = () => { held = new Promise((resolve) => { release = resolve; }); };
  const visit = createVisit({
    ask: async (name) => { said.set(`asked for ${name}`); await held; return name === "sales.csv" ? places.shift() ?? null : `/${name.split(" ")[0]}/${name}`; },
    write: async (path, bytes) => {
      if (path.startsWith("/locked")) throw refuse("EACCES");
      // NSH refuses what it cannot hold beside the file that it still writes.
      if (writing) throw refuse("ERR_NSH_QUOTA_EXCEEDED");
      writing = true;
      await new Promise((resolve) => setTimeout(resolve, 100));
      await held;
      writing = false;
      disk.set(path, new TextDecoder().decode(bytes));
      if (path.startsWith("/full")) throw refuse("ENOSPC");
      said.set(`wrote ${path}: ${disk.get(path)}`);
    },
    remove: async (path) => { disk.delete(path); said.set(`removed ${path}`); },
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
        setTimeout(() => shared.update((all) => [...all, `shared ${path}: ${disk.get(path)}`]), 300);
        return { action: "shared", target: null };
      },
    }),
  });
  const Do = (props: { name: string; onPress: () => void }) => <Button accessibilityLabel={props.name} onPress={props.onPress}><Text>{props.name}</Text></Button>;
  return (
    <View class="flex-1">
      <If when={!away()}>
        <If when={picture()} else={<FilesPage visit={visit} folder="outputs" back={null} onOpen={() => null} onUp={() => null} onPicture={picture.set} />}>
          {(open) => <PicturePage visit={visit} picture={open()} back={{ label: "Back", onPress: () => picture.set(null) }} />}
        </If>
      </If>
      <Text>{said()}</Text>
      <Text>{shared().join("; ")}</Text>
      <View class="flex-row gap-3">
        <Do name="Hold" onPress={hold} />
        <Do name="Go on" onPress={() => release()} />
        <Do name="Other team" onPress={() => me.update((now) => now && { ...now, orgId: "two" })} />
        <Do name="Start over" onPress={forgetTold} />
        <Do name="Stored" onPress={() => said.set(`stored ${[...disk.keys()].join(", ")}`)} />
        <Do name="Tidy" onPress={() => disk.clear()} />
        <Do name="Away" onPress={() => away.update((now) => !now)} />
      </View>
      <Notes />
    </View>
  );
}

mount(() => <Files />);
