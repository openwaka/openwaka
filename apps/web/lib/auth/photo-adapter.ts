import { authPhotoUrls } from "@waka/db";
import type { DBAdapter } from "better-auth";

/** Keep image bytes behind the photo route, including inside organization transactions. */
export function photoAdapter(adapter: DBAdapter): DBAdapter {
  return new Proxy(adapter, {
    get(target, key) {
      const method = Reflect.get(target, key);
      if (typeof method !== "function") return method;
      // Better Auth passes the callback a bare adapter, and the callback's own result may not be a row.
      if (key === "transaction") {
        return (run: (tx: DBAdapter) => unknown) => Reflect.apply(method, target, [(tx: DBAdapter) => run(photoAdapter(tx))]);
      }
      return async (...args: unknown[]) => {
        const input = args[0] as { model?: string; data?: Record<string, unknown>; update?: Record<string, unknown> } | undefined;
        if (input?.model === "user") {
          if (key === "create") args[0] = { ...input, data: { ...input.data, image: null } };
          if (key === "update" || key === "updateMany") {
            const update = { ...input.update };
            delete update.image;
            args[0] = { ...input, update };
            if (!Object.values(update).some(value => value !== undefined)) {
              return key === "updateMany" ? 0 : authPhotoUrls(await target.findOne(args[0] as Parameters<DBAdapter["findOne"]>[0]));
            }
          }
        }
        return authPhotoUrls(await Reflect.apply(method, target, args));
      };
    },
  });
}
