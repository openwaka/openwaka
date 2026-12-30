import { registerHooks } from "node:module";

/** Loads a channel in a test. tsx loads it as CommonJS, and Chat SDK exposes only its import condition. */
async function loadChannel<T>(load: () => Promise<T>) {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  try {
    return await load();
  } finally {
    hook.deregister();
  }
}

export const loadWebChannel = () => loadChannel(async () => (await import("../channels/web")).default);
export const loadWhatsappChannel = () => loadChannel(() => import("../channels/whatsapp"));
export const loadImessageChannel = () => loadChannel(() => import("../channels/imessage"));
export const loadEmailChannel = () => loadChannel(() => import("../channels/email"));
