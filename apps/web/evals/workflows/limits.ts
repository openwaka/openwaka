import type { Case } from "../user-cases/fixture";
import { blobs } from "../user-cases/storage";

export async function keys(f: Case, prefix: string) {
  const paths = [];
  for await (const item of (await blobs(f)).objects().list(prefix)) paths.push(item.key);
  return paths.sort();
}

export async function atLimit(max: number, request: () => Promise<Response>) {
  const saved = process.env.FILE_MAX_PATHS;
  process.env.FILE_MAX_PATHS = String(max);
  try {
    const response = await request();
    return { status: response.status, body: await response.json() };
  } catch (error) {
    if (!(error instanceof Error && error.message === "path_limit_exceeded")) throw error;
    return { status: 500, body: { uncaught: "path_limit_exceeded" } };
  } finally {
    if (saved === undefined) delete process.env.FILE_MAX_PATHS;
    else process.env.FILE_MAX_PATHS = saved;
  }
}
