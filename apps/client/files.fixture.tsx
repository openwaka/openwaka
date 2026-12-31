import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";

import { me } from "./src/session";
import { createVisit, FilesPage, PicturePage, type OpenPicture } from "./src/workspace-files";

/** The files on a device that a test can use. The person closes the save dialog once, then picks a place where nothing can be written, and then a good one. The share sheet takes everything. After "Hold" the dialog and the disk wait for "Go on", and the member may be in another team by then. */
function Files() {
  const said = signal("nothing");
  const picture = signal<OpenPicture | null>(null);
  const places = [null, "/locked/sales.csv", "/desk/sales.csv", "/desk/more.csv"];
  const disk = new Map<string, string>();
  let [held, release] = [Promise.resolve(), () => {}];
  const hold = () => { held = new Promise((resolve) => { release = resolve; }); };
  const visit = createVisit({
    ask: async (name) => { said.set(`asked for ${name}`); await held; return places.shift() ?? null; },
    write: async (path, bytes) => {
      if (path.startsWith("/locked")) throw new Error("EACCES");
      await held;
      disk.set(path, new TextDecoder().decode(bytes));
      said.set(`wrote ${path}: ${disk.get(path)}`);
    },
    remove: async (path) => { disk.delete(path); said.set(`removed ${path}`); },
    share: () => ({ show: async ({ files }) => { said.set(`shared ${files![0]}: ${disk.get(files![0]!)}`); return { action: "shared", target: null }; } }),
  });
  return (
    <View class="flex-1">
      <If when={picture()} else={<FilesPage visit={visit} folder="outputs" back={null} onOpen={() => null} onUp={() => null} onPicture={picture.set} />}>
        {(open) => <PicturePage visit={visit} picture={open()} back={{ label: "Back", onPress: () => picture.set(null) }} />}
      </If>
      <Text>{said()}</Text>
      <Button accessibilityLabel="Hold" onPress={hold}><Text>Hold</Text></Button>
      <Button accessibilityLabel="Go on" onPress={() => release()}><Text>Go on</Text></Button>
      <Button accessibilityLabel="Other team" onPress={() => me.update((now) => now && { ...now, orgId: "two" })}><Text>Other team</Text></Button>
    </View>
  );
}

mount(() => <Files />);
