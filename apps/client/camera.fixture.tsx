import { mount, View } from "nsh";

import { AttachButton, createUploads, Tray } from "./src/uploads";

/** What a phone's composer has for files, with a camera that a test can use. The third photo works, after the system and then the camera have refused. */
function Composer() {
  let taken = 0;
  const uploads = createUploads(() => ({
    takePhoto: async () => {
      taken++;
      if (taken < 3) throw Object.assign(new Error("no photo"), { code: taken === 1 ? "EACCES" : undefined });
      const file = new File([new Uint8Array([255, 216, 255])], "photo.jpg", { type: "image/jpeg" });
      return { file, size: { width: 10, height: 10 } };
    },
  }));
  return <View class="flex-1 justify-end p-4"><Tray uploads={uploads} /><AttachButton uploads={uploads} onPick={(kind) => void uploads.pick(kind)} /></View>;
}

mount(() => <Composer />);
