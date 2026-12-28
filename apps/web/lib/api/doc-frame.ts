export const DOC_FRAME_SCRIPT_PATH = "/doc-reader/frame.js";

// Published Markdown snapshots put the charset declaration in the first 64 bytes.
const CHARSET = Buffer.from('<meta charset="utf-8">');
const HEAD_PREFIX_BYTES = 128;
const SCRIPT = Buffer.from(`<script defer src="${DOC_FRAME_SCRIPT_PATH}"></script>`);

/** Add the framed-reader script (public/doc-reader/frame.js) after the charset declaration while streaming the original snapshot bytes. */
export function withDocFrameScript(body: ReadableStream<Uint8Array>, prefixLimit = HEAD_PREFIX_BYTES) {
  let prefix: Buffer | null = Buffer.alloc(0);
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (prefix === null) {
        controller.enqueue(chunk);
        return;
      }

      const take = Math.min(chunk.byteLength, prefixLimit);
      prefixLimit -= take;
      prefix = Buffer.concat([prefix, chunk.subarray(0, take)]);
      const charset = prefix.indexOf(CHARSET);
      if (charset === -1 && prefixLimit > 0) {
        // Interactive snapshots may have long opening tags. Retain only a possible partial match.
        const consumed = prefix.byteLength - CHARSET.byteLength + 1;
        if (consumed > 0) {
          controller.enqueue(prefix.subarray(0, consumed));
          prefix = prefix.subarray(consumed);
        }
        return;
      }

      if (charset === -1) {
        controller.enqueue(prefix);
      } else {
        const end = charset + CHARSET.byteLength;
        controller.enqueue(prefix.subarray(0, end));
        controller.enqueue(SCRIPT);
        controller.enqueue(prefix.subarray(end));
      }
      if (take < chunk.byteLength) controller.enqueue(chunk.subarray(take));
      prefix = null;
    },
    flush(controller) {
      if (prefix?.byteLength) controller.enqueue(prefix);
    },
  }));
}
