import {
  LocalDirBlobStore,
  S3BlobStore,
  readS3BlobConfig,
  readS3IntegrationEnv,
  retryPrivateStorageCleanup,
  type BlobStore,
  type ObjectStore,
} from "@waka/db";

import { eventLogsEnabled, logEvent } from "../event-log";

/** Observe the store's public outcomes, after it handles missing keys and conditional writes. */
export function observedBlobStore(store: BlobStore, orgId?: string): BlobStore {
  function failed(reason: "read_failed" | "write_failed", error: unknown): never {
    if (!(error instanceof Error && (error.name === "AbortError" || error.name === "ObjectTooLargeError"))) {
      logEvent("storage.failed", { org_id: orgId, reason }, "ERROR");
    }
    throw error;
  }
  const read = <T>(operation: Promise<T>) => operation.catch(error => failed("read_failed", error));
  const write = <T>(operation: Promise<T>) => operation.catch(error => failed("write_failed", error));
  function observeStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    let cancelled = false;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (cancelled) return;
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          if (cancelled) return;
          failed("read_failed", error);
        }
      },
      cancel(reason) {
        cancelled = true;
        return reader.cancel(reason);
      },
    });
  }
  function objects(): ObjectStore {
    const target = store.objects();
    return {
      get: (...args) => read(target.get(...args)),
      getUnlessMatch: (...args) => read(target.getUnlessMatch(...args)),
      head: key => read(target.head(key)),
      openStream: async (...args) => {
        const opened = await read(target.openStream(...args));
        return opened ? { ...opened, body: observeStream(opened.body) } : null;
      },
      listDirectory: prefix => read(target.listDirectory(prefix)),
      listDirectoryPage: (...args) => read(target.listDirectoryPage(...args)),
      async *list(...args) {
        try { yield* target.list(...args); } catch (error) { failed("read_failed", error); }
      },
      put: (...args) => write(target.put(...args)),
      copy: (...args) => write(target.copy(...args)),
      delete: key => write(target.delete(key)),
      deleteMany: keys => write(target.deleteMany(keys)),
    };
  }
  return {
    get: key => read(store.get(key)), head: key => read(store.head(key)),
    put: (...args) => write(store.put(...args)), delete: key => write(store.delete(key)), objects,
  };
}

/** Resolve the configured AWS bucket or the local development and test store. */
export function workspaceBlobStore(env: NodeJS.ProcessEnv = process.env, orgId?: string): BlobStore {
  const s3 = readS3BlobConfig(env);
  if (env.VERCEL && (!s3?.roleArn || s3.endpoint)) {
    throw new Error("The Vercel deployment requires the AWS S3 integration. Connect the store as WAKA to set WAKA_S3_BUCKET_NAME, WAKA_AWS_REGION and WAKA_AWS_ROLE_ARN.");
  }
  if (s3) {
    const store = S3BlobStore.fromConfig(s3);
    return eventLogsEnabled(process.env) ? observedBlobStore(store, orgId) : store;
  }
  const dir = env.WAKA_LOCAL_BLOB_DIR?.trim();
  if (dir) return new LocalDirBlobStore(dir);
  throw new Error("Set WAKA_LOCAL_BLOB_DIR or configure an S3 bucket for local development.");
}

export function hasMemoryStorage() {
  return !!(readS3IntegrationEnv(process.env).WAKA_S3_BUCKET_NAME || (!process.env.VERCEL && process.env.WAKA_LOCAL_BLOB_DIR?.trim()));
}

/** Try the committed cleanup now or, from the maintenance tick, retry any pending cleanup. */
export async function flushPrivateStorageCleanup(ids?: readonly string[], blobs?: BlobStore | null) {
  if (blobs === null) return;
  await retryPrivateStorageCleanup(() => (blobs ?? workspaceBlobStore()).objects(), { ids }).catch(() => {
    console.error(JSON.stringify({ event: "waka.deletion.storage_error", scope: "private_storage_queue" }));
  });
}
