import { registerHooks } from "node:module";

/** Loads the Web channel in a test. tsx loads it as CommonJS, and Chat SDK exposes only its import condition. */
export async function loadWebChannel() {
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
    return (await import("../channels/web")).default;
  } finally {
    hook.deregister();
  }
}
