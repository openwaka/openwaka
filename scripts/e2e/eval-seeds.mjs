import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// Local eval sandboxes have no workspace mounts, so the docker wrapper in slack-evals.mjs copies the team files of a case
// into the sandbox of each of its sessions. Eve can start that sandbox before the files are staged. The wrapper therefore
// waits for `seed/<session>.staged` while `seed/expected` holds the marker of any case. Cases overlap, so each has its own.

/**
 * Announce that a running case has team files.
 * @param {string} blobs
 * @param {string} caseId
 */
export async function expectTeamFiles(blobs, caseId) {
  const expected = join(blobs, "seed", "expected");
  await mkdir(expected, { recursive: true });
  await writeFile(join(expected, caseId), "");
}

/**
 * Stage the team files of a session. Call it for every session, also without files, or its sandbox waits for another case's.
 * @param {string} blobs
 * @param {string} sessionId
 * @param {Iterable<[path: string, content: string]>} files
 */
export async function stageTeamFiles(blobs, sessionId, files) {
  const seed = join(blobs, "seed");
  await mkdir(seed, { recursive: true });
  for (const [path, content] of files) {
    const file = join(seed, sessionId, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  await writeFile(join(seed, sessionId + ".staged"), "");
}

/**
 * Remove the marker of a case that ended. The other cases keep theirs.
 * @param {string} blobs
 * @param {string} caseId
 */
export async function forgetTeamFiles(blobs, caseId) {
  await rm(join(blobs, "seed", "expected", caseId), { force: true });
}
