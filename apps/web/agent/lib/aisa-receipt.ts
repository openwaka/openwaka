import { waitUntil } from "@vercel/functions";

/** Stop the caller's wait on cancellation. A sent request still needs its receipt, up to the transport's own deadline. */
export async function waitForReceipt<T>(work: Promise<T>, signal: AbortSignal, graceMs = 0): Promise<T> {
  if (process.env.VERCEL) waitUntil(work.catch(() => undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      if (graceMs > 0) timer = setTimeout(() => reject(signal.reason), graceMs);
      else reject(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}
