import { mount, signal, Text, View } from "nsh";

import { createVisit, FilesPage, PicturePage, type OpenPicture } from "./src/workspace-files";

/** The files on a device that a test can use. The person closes the save dialog once, then picks a place where nothing can be written, and then a good one. The share sheet takes everything. */
function Files() {
  const said = signal("nothing");
  const picture = signal<OpenPicture | null>(null);
  const places = [null, "/locked/sales.csv", "/desk/sales.csv", "/desk/more.csv"];
  const disk = new Map<string, string>();
  const visit = createVisit({
    ask: async (name) => { said.set(`asked for ${name}`); return places.shift() ?? null; },
    write: async (path, bytes) => {
      if (path.startsWith("/locked")) throw new Error("EACCES");
      disk.set(path, new TextDecoder().decode(bytes));
      said.set(`wrote ${path}: ${disk.get(path)}`);
    },
    share: () => ({ show: async ({ files }) => { said.set(`shared ${files![0]}: ${disk.get(files![0]!)}`); return { action: "shared", target: null }; } }),
  });
  return (
    <View class="flex-1">
      <If when={picture()} else={<FilesPage visit={visit} folder="outputs" back={null} onOpen={() => null} onUp={() => null} onPicture={picture.set} />}>
        {(open) => <PicturePage visit={visit} picture={open()} back={{ label: "Back", onPress: () => picture.set(null) }} />}
      </If>
      <Text>{said()}</Text>
    </View>
  );
}

mount(() => <Files />);
