import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { createHmac } from "node:crypto";
import { posix } from "node:path";
import { databaseSecret, db, parseWebThreadId, readS3BlobConfig, sandboxSpaceMounts, sandboxSpacePolicy, SKILLS_DIR, type SandboxSpace } from "@waka/db";
import type { SandboxSession } from "eve/sandbox";
import { defineTool, type ToolContext, type ToolDefinition } from "eve/tools";

import { logEvent } from "../../lib/event-log";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { isSkillSubmissionsEnabled } from "../../lib/feature-flags";
import { PERSONAL_CONTEXT_PATH } from "../../lib/api/personal-context";
import { automatedTurn, chatAudience, requireTeamAudience, teamAudience, turnChatAudience } from "./chat-audience";
import { sessionIdentity, type SessionIdentity } from "./identity";
import { isSlackGuest, memberScope, requireMember } from "./tool-support";
import { verifiedChat } from "./verified-chat";

type SandboxRun = Pick<SandboxSession, "run">;
type WorkspaceSpace = SandboxSpace & { automated?: boolean };
type Mounts = ReturnType<typeof sandboxSpaceMounts> & Pick<WorkspaceSpace, "teamSkillsWritable" | "automated">;
type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string; expiration?: Date };
type Auth = ToolContext["session"]["auth"];

export const SCRATCH_WORKSPACE = "/tmp/waka-scratch";
/** Long tool results of an internal shared chat. They can come from one member's account, so they stay out of the team's files. */
export const SHARED_RESULTS = "/tmp/waka-results";
const TEAM_SKILLS_PATH = `/team${SKILLS_DIR}`;
const TEAM_SKILLS_REFUSAL = "Only an admin can change team skills. Tell the user to ask an admin, or offer to save it in their private files under /member instead.";

async function canChangeTeamSkills(auth: Auth, room?: Awaited<ReturnType<typeof chatAudience>>): Promise<boolean> {
  if (automatedTurn(auth) || auth.current?.attributes.eventRunId || isSlackGuest(auth)) return false;
  const scope = memberScope(auth);
  if (!scope?.userId || !scope.memberId) return false;
  const { audience, teamAllowed } = room ?? await chatAudience(auth);
  if (!teamAllowed || !teamAudience(audience)) return false;
  const { orgId, userId, memberId } = scope;
  const member = await db.query.member.findFirst({ where: { id: memberId, organizationId: orgId, userId }, columns: { role: true } });
  if (!member) throw new Error("A current workspace member is required.");
  return isOrgAdminRole(member.role);
}

/** Names the way to submit a draft only where it works. This is a tool result, so the cached prompt stays the same. */
async function teamSkillsRefusal(auth: Auth) {
  const { orgId } = sessionIdentity(auth.current ? { current: auth.current } : undefined);
  if (!await isSkillSubmissionsEnabled(orgId) || !await verifiedChat(auth)) return TEAM_SKILLS_REFUSAL;
  return "Only an admin can change team skills. Finish the draft in drafts/<name>/ of the workspace and call workspace_settings submit_team_skill, which asks the user to confirm and sends it to the admins. An admin publishes it or returns it with a reason. If that is refused, tell the user to ask an admin, or offer to save the draft in their private files under /member.";
}

function slackSharedThread(principal: NonNullable<Auth["current"]>) {
  if (principal.authenticator !== "waka-slack") return null;
  const attrs = principal.attributes;
  if (attrs.slackExternalSender === "true") return null;
  const scheduled = Boolean(attrs.scheduledOccurrenceId);
  const thread = scheduled ? attrs.threadId : attrs.slackThreadId;
  const teamId = attrs.slackTeamId;
  if (typeof teamId !== "string" || !teamId || typeof thread !== "string" || !/^[CG][A-Z0-9]+:\d+\.\d+$/.test(thread)) return null;
  const parts = principal.issuer?.split(":");
  const connectionId = parts?.length === 4 && parts[0] === "slack" && parts[1] && parts[2] && parts[3] &&
    parts[2] === attrs.memberId && parts[3] === attrs.slackUserId ? parts[1] : null;
  if (!scheduled && !connectionId) return null;
  return { teamId, thread, connectionId };
}

function sameSharedSlackThread(current: Auth["current"], initiator: NonNullable<Auth["initiator"]>) {
  if (!current) return false;
  const now = slackSharedThread(current);
  const first = slackSharedThread(initiator);
  if (!now || !first || now.teamId !== first.teamId || now.thread !== first.thread) return false;
  return !now.connectionId || !first.connectionId || now.connectionId === first.connectionId;
}

function workspaceIdentity(auth: Auth) {
  const current = auth.current;
  const identity = sessionIdentity(current ? { current } : undefined);
  let sharedSlack = false;
  if (auth.initiator) {
    const owner = sessionIdentity({ current: auth.initiator });
    // A shared web goal or shared Slack channel thread keeps its first speaker as initiator.
    // The audience of this turn still decides every mount, including the return to a private chat.
    const web = current?.authenticator === "waka-web" && auth.initiator.authenticator === "waka-web" &&
      current.attributes.webThreadId === auth.initiator.attributes.webThreadId && parseWebThreadId(current.attributes.webThreadId);
    const sameGoal = web && web.conversation && (current?.attributes.webAudience || web.memberId === identity.memberId);
    sharedSlack = sameSharedSlackThread(current, auth.initiator);
    if (identity.orgId !== owner.orgId || (!sameGoal && !sharedSlack && (identity.userId !== owner.userId || identity.memberId !== owner.memberId))) {
      throw new Error("The session's workspace identity changed.");
    }
  }
  return { identity, sharedSlack };
}

function spaceForAudience(
  auth: Auth, identity: SessionIdentity, audience: Awaited<ReturnType<typeof requireTeamAudience>>, sharedSlack = false,
): WorkspaceSpace {
  if (sharedSlack && audience === "direct") throw new Error("The session's workspace identity changed.");
  if (audience !== "direct" || !identity.userId) return { kind: "org", organizationId: identity.orgId };
  // The server can supply this claim after resolving a distinct linked workspace.
  // A WhatsApp binding already resolves to the member's own workspace.
  const linked = auth.current?.attributes.linkedUserId;
  return {
    kind: "user", organizationId: identity.orgId, userId: identity.userId,
    automated: automatedTurn(auth),
    linkedUserId: typeof linked === "string" ? linked : null,
  };
}

export async function sandboxSpace(auth: Auth): Promise<WorkspaceSpace> {
  const { identity, sharedSlack } = workspaceIdentity(auth);
  if (isSlackGuest(auth)) throw new Error("Team files are unavailable in this chat.");
  return spaceForAudience(auth, identity, await requireTeamAudience(auth), sharedSlack);
}

const STATE = "/run/waka-workspace";
const CHECK = [
  `test "$(cat ${STATE}/boot)" = "$(cat /proc/sys/kernel/random/boot_id)" || exit 1`,
  `test "$(cat ${STATE}/prefixes)" = "$WAKA_TEAM:$WAKA_MEMBER:$WAKA_LINKED:$WAKA_SKILLS" || exit 1`,
  `test "$(date +%s)" -lt "$(cat ${STATE}/refresh)" || exit 1`,
  'alive() { mountpoint -q "$1" && timeout 3 stat "$1" >/dev/null; }',
  "alive /team || exit 1",
  'if test -n "$WAKA_MEMBER"; then alive /member; else ! mountpoint -q /member; fi || exit 1',
  'if test -n "$WAKA_LINKED"; then alive /linked-member; else ! mountpoint -q /linked-member; fi || exit 1',
].join("\n");

const LOCK = [
  "set -eu",
  'trap \'rc=$?; if [ "$rc" -ne 0 ]; then printf "waka_mount_step=%s exit=%s\\n" "${WAKA_STEP:-lock}" "$rc" >&2; fi\' EXIT',
  "umask 022",
  `install -d -m 755 ${STATE}`,
  `exec 9>${STATE}/lock`,
  "flock 9",
].join("\n");
const UNMOUNT = [
  `rm -f ${STATE}/refresh`,
  "WAKA_STEP=unmount",
  'serves_mount() {',
  '  test "$1/exe" -ef /usr/bin/s3fs && grep -Fzxq -- "$2" "$1/cmdline" 2>/dev/null',
  '}',
  'stop_s3fs() {',
  '  for signal in TERM KILL; do',
  '    serves_mount "$1" "$2" || return 0',
  '    kill -"$signal" "${1##*/}" 2>/dev/null || true',
  '    for attempt in $(seq 10); do',
  '      serves_mount "$1" "$2" || return 0',
  '      sleep 0.1',
  '    done',
  '  done',
  '  ! serves_mount "$1" "$2"',
  '}',
  'for root in /team /member /linked-member; do',
  '  for proc in /proc/[0-9]*; do stop_s3fs "$proc" "$root"; done',
  '  while findmnt -rn --nocanonicalize --mountpoint "$root" >/dev/null; do',
  '    umount "$root" 2>/dev/null || umount -l "$root"',
  '  done',
  'done',
  // Fail closed if mount discovery failed or another mount remains underneath.
  `awk '$5 == "/team" || $5 == "/member" || $5 == "/linked-member" { exit 1 }' /proc/self/mountinfo`,
  // Clear stray local files left under unmounted roots (e.g. by a stopped process), so they neither leak nor block s3fs.
  'for root in /team /member /linked-member; do',
  '  if test -d "$root" && test ! -L "$root"; then',
  '    find "$root" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +',
  '  fi',
  'done',
].join("\n");
const PREFIXES = `printf "%s" "$WAKA_TEAM:$WAKA_MEMBER:$WAKA_LINKED:$WAKA_SKILLS" > ${STATE}/prefixes`;
const MOUNT = [
  LOCK,
  "WAKA_STEP=fuse",
  "test -c /dev/fuse",
  `if (\n${CHECK}\n) 2>/dev/null; then exit 0; fi`,
  UNMOUNT,
  'mount_prefix() {',
  '  WAKA_STEP="mount:$2"',
  '  if test -L "$2" || (test -e "$2" && test ! -d "$2"); then rm -f "$2"; fi',
  '  install -d -m 755 "$2"',
  '  test -n "$1" || return 0',
  // FUSE daemons must not hold the mount lock; nonempty guards against a stray write racing between cleanup and mount.
  '  s3fs "$WAKA_BUCKET:/$1" "$2" -o "url=https://s3.$WAKA_REGION.amazonaws.com,endpoint=$WAKA_REGION,compat_dir,allow_other,nonempty,uid=$SUDO_UID,gid=$SUDO_GID,umask=0077,mp_umask=0077,stat_cache_expire=1${3:-}" 9>&-',
  '}',
  'mount_prefix "$WAKA_TEAM" /team',
  'mount_prefix "$WAKA_MEMBER" /member',
  'mount_prefix "$WAKA_LINKED" /linked-member ,ro',
  "WAKA_STEP=state",
  PREFIXES,
  `cat /proc/sys/kernel/random/boot_id > ${STATE}/boot`,
  `printf "%s" "$WAKA_REFRESH" > ${STATE}/refresh`,
  "WAKA_STEP=check",
  CHECK,
].join("\n");

export function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/** Scrub credentials, bucket and workspace paths from mount stderr before writing a server diagnostic warning. */
export function sanitizeMountStderr(stderr: string, redact: (string | null | undefined)[] = []): string {
  let clean = stderr;
  for (const value of redact) {
    if (value) clean = clean.split(value).join("[redacted]");
  }
  clean = clean
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]")
    .replace(/(AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)\s*=\s*)[^\s'"]+/g, "$1[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return clean.slice(0, 300);
}

async function unmountWorkspace(sandbox: SandboxRun, signal?: AbortSignal) {
  const result = await sandbox.run({
    command: "exec sudo -n -E bash --noprofile --norc -c " + shellQuote([LOCK, UNMOUNT, PREFIXES].join("\n")),
    env: { BASH_ENV: "", ENV: "", WAKA_TEAM: "", WAKA_MEMBER: "", WAKA_LINKED: "", WAKA_SKILLS: "" },
    signal,
  });
  if (result.exitCode !== 0) {
    console.warn(JSON.stringify({
      event: "waka.sandbox.mount_failed", op: "unmount", exitCode: result.exitCode, stderr: sanitizeMountStderr(result.stderr),
    }));
    throw new Error("Could not unmount the workspace.");
  }
}

export async function ensureWorkspaceMounts(
  sandbox: SandboxRun, mounts: Mounts, config: { bucket: string; region: string },
  mint: () => Promise<Credentials>, signal?: AbortSignal,
) {
  const env = {
    BASH_ENV: "", ENV: "",
    WAKA_TEAM: mounts.team, WAKA_MEMBER: mounts.member ?? "", WAKA_LINKED: mounts.linkedMember ?? "",
    WAKA_SKILLS: (mounts.teamSkillsWritable ? "rw" : "ro") + (mounts.automated ? ":automated" : ""),
  };
  const check = await sandbox.run({ command: CHECK, env, signal });
  if (check.exitCode === 0) return;

  const credentials = await mint();
  const refresh = credentials.expiration && Math.floor((credentials.expiration.getTime() - 5 * 60_000) / 1000);
  if (!credentials.sessionToken || !refresh || refresh <= Date.now() / 1000) {
    throw new Error("Sandbox S3 credentials are unavailable.");
  }
  const result = await sandbox.run({
    command: "exec sudo -n -E bash --noprofile --norc -c " + shellQuote(MOUNT),
    env: {
      ...env,
      AWS_ACCESS_KEY_ID: credentials.accessKeyId,
      AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
      AWS_SESSION_TOKEN: credentials.sessionToken,
      WAKA_BUCKET: config.bucket,
      WAKA_REGION: config.region,
      WAKA_REFRESH: String(refresh),
    },
    signal,
  });
  if (result.exitCode !== 0) {
    console.warn(JSON.stringify({
      event: "waka.sandbox.mount_failed",
      op: "mount",
      exitCode: result.exitCode,
      stderr: sanitizeMountStderr(result.stderr, [
        credentials.accessKeyId, credentials.secretAccessKey, credentials.sessionToken,
        config.bucket, mounts.team, mounts.member, mounts.linkedMember,
      ]),
    }));
    throw new Error("Could not mount the workspace.");
  }
}

/** Linked spaces and automated turns must never expose the member's personal context through the shell. */
export function workspacePolicy(bucket: string, space: WorkspaceSpace) {
  const base = sandboxSpacePolicy({ bucket, space });
  const mounts = sandboxSpaceMounts(space);
  const restricted = space.automated && mounts.member ? space.organizationId + "/member/*" : mounts.linkedMember;
  if (!restricted) return base;
  const policy = JSON.parse(base);
  // The grants already scope the bucket. Omitting its name from this deny keeps the STS policy under 2,048 characters.
  policy.Statement.push({
    Effect: "Deny", Action: ["s3:*"], Resource: ["arn:aws:s3:::*/" + restricted + PERSONAL_CONTEXT_PATH],
  });
  return JSON.stringify(policy);
}

async function mountWorkspaceSpaces(sandbox: SandboxRun, space: WorkspaceSpace, signal?: AbortSignal) {
  const config = readS3BlobConfig(process.env);
  const roleArn = config?.roleArn;
  if (!config || config.endpoint || !roleArn) throw new Error("The sandbox requires an AWS S3 bucket and OIDC role. Check WAKA_S3_BUCKET_NAME, WAKA_AWS_REGION and WAKA_AWS_ROLE_ARN.");
  const blobs = workspaceBlobStore(process.env, space.organizationId);
  const mounts = { ...sandboxSpaceMounts(space), teamSkillsWritable: space.teamSkillsWritable, automated: space.automated };
  await ensureWorkspaceMounts(sandbox, mounts, config, async () => {
    // s3fs needs a prefix to exist before mounting it, including for a new organization or member.
    const folders = [mounts.team + "/workspace/"];
    if (mounts.member) folders.push(mounts.member + "/workspace/");
    if (mounts.linkedMember) folders.push(mounts.linkedMember + "/");
    const objects = blobs.objects();
    await Promise.all(folders.map((key) => objects.put(key, new Uint8Array(), {
      ifAbsent: true, contentType: "application/x-directory", metadata: { mode: "16877" },
    })));
    return awsCredentialsProvider({
      roleArn,
      roleSessionName: ("waka-sandbox-" + (space.kind === "user" ? space.userId : space.organizationId)).slice(0, 64),
      clientConfig: { region: config.region },
      policy: workspacePolicy(config.bucket, space),
      durationSeconds: 900,
    })();
  }, signal);
}

export async function mountWorkspace(sandbox: SandboxRun, space: WorkspaceSpace, signal?: AbortSignal) {
  try {
    await mountWorkspaceSpaces(sandbox, space, signal);
  } catch (error) {
    if (!signal?.aborted) logEvent("sandbox.failed", { org_id: space.organizationId, reason: "mount_failed" }, "ERROR");
    throw error;
  }
}

/**
 * Files here belong to this session's sandbox only. They are never stored for the team or a member. A goal with colleagues works here.
 * Results from the time the room was internal go away, as the team's files do.
 */
export async function scratchWorkspace(sandbox: SandboxRun, signal?: AbortSignal) {
  const result = await sandbox.run({
    command: `rm -rf ${SHARED_RESULTS} && test ! -L ${SCRATCH_WORKSPACE} && install -d -m 700 ${SCRATCH_WORKSPACE} && test -w ${SCRATCH_WORKSPACE}`, signal,
  });
  if (result.exitCode !== 0) throw new Error("Could not prepare the scratch workspace.");
  return SCRATCH_WORKSPACE;
}

/**
 * Docker keeps one /workspace for the whole session, and the model can use sudo there. While colleagues are in a goal, the
 * owner's files wait outside it in one encrypted archive. The key is derived here: the model never sees it, and a copy of
 * the agent, which starts without session state, gets the same one.
 */
const PRIVATE_FILES = ["set -euo pipefail", "install -d -m 700 /var/lib/waka-private", "cd /var/lib/waka-private", "exec 9>lock", "flock 9"];
const CIPHER = "-aes-256-cbc -pbkdf2 -pass env:WAKA_FILES_KEY";
const SEAL = [...PRIVATE_FILES,
  "if test ! -e sealed; then",
  "  mkdir -p open",
  "  find /workspace -mindepth 1 -maxdepth 1 ! -name .eve -exec mv -t open {} +",
  `  tar c -C open . | openssl enc ${CIPHER} -out new`,
  "  mv new sealed",
  "fi",
  "rm -rf open",
].join("\n");
const UNSEAL = [...PRIVATE_FILES,
  "test -e sealed || exit 0",
  `openssl enc -d ${CIPHER} -in sealed | tar xp --no-overwrite-dir -C /workspace`,
  "rm sealed",
].join("\n");

async function keepPrivateFiles(sandbox: SandboxRun, sealed: boolean, threadId: string, signal?: AbortSignal) {
  const secret = process.env.BETTER_AUTH_SECRET?.trim() || databaseSecret("goal-files");
  if (!secret) throw new Error("Set BETTER_AUTH_SECRET to keep a goal's private files.");
  const result = await sandbox.run({
    command: "exec sudo -n -E bash --noprofile --norc -c " + shellQuote(sealed ? SEAL : UNSEAL),
    env: { BASH_ENV: "", ENV: "", WAKA_FILES_KEY: createHmac("sha256", secret).update("waka:goal-files:").update(threadId).digest("hex") }, signal,
  });
  if (result.exitCode !== 0) throw new Error("Could not prepare the goal's private files.");
}

const webGoalConversation = (auth: Auth) =>
  auth.current?.authenticator === "waka-web" && parseWebThreadId(auth.current.attributes.webThreadId)?.conversation;

/** Without mounts, a chat that never has other people in it needs no audience check. */
const alwaysLocal = (auth: Auth) =>
  !process.env.VERCEL && !webGoalConversation(auth) && auth.current?.authenticator !== "waka-slack" && auth.current?.authenticator !== "waka-teams";

/** Whether `workspaceDirectory` is /workspace in this chat, read without touching the sandbox. */
export async function worksInSession(ctx: Parameters<typeof turnChatAudience>[0] & { session: { auth: Auth } }): Promise<boolean> {
  const { auth } = ctx.session;
  if (process.env.VERCEL || !auth.current) return false;
  if (alwaysLocal(auth)) return true;
  const { identity, sharedSlack } = workspaceIdentity(auth);
  const { audience, teamAllowed } = await turnChatAudience(ctx);
  return teamAllowed && spaceForAudience(auth, identity, audience, sharedSlack).kind === "user";
}

export async function workspaceDirectory(ctx: {
  session: { auth: Auth };
  getSandbox(): Promise<SandboxRun>;
  abortSignal?: AbortSignal;
}): Promise<string> {
  const auth = ctx.session.auth;
  const goal = webGoalConversation(auth);
  if (alwaysLocal(auth)) return "/workspace";
  const { identity, sharedSlack } = workspaceIdentity(auth);
  await requireMember(auth);
  const room = await chatAudience(auth);
  const { audience, teamAllowed } = room;
  if (!teamAllowed || isSlackGuest(auth)) {
    const sandbox = await ctx.getSandbox();
    if (process.env.VERCEL) {
      await unmountWorkspace(sandbox, ctx.abortSignal);
    } else {
      const cleanup = await sandbox.run({
        command: "if test -e /team/workspace; then sudo -n rm -rf /team/workspace; fi",
        signal: ctx.abortSignal,
      });
      if (cleanup.exitCode !== 0) throw new Error("Could not clean up the team workspace.");
    }
    return scratchWorkspace(sandbox, ctx.abortSignal);
  }
  const space = spaceForAudience(auth, identity, audience, sharedSlack);
  if (!process.env.VERCEL) {
    if (goal) await keepPrivateFiles(await ctx.getSandbox(), space.kind === "org", String(auth.current!.attributes.webThreadId), ctx.abortSignal);
    if (space.kind === "user") return "/workspace";
    const sandbox = await ctx.getSandbox();
    const result = await sandbox.run({ command: 'test -d /team/workspace || sudo -n install -d -o "$(id -u)" -g "$(id -g)" /team/workspace', signal: ctx.abortSignal });
    if (result.exitCode !== 0) throw new Error("Could not prepare the team workspace.");
  } else {
    space.teamSkillsWritable = await canChangeTeamSkills(auth, room);
    await mountWorkspace(await ctx.getSandbox(), space, ctx.abortSignal);
  }
  // Only the people in a goal may read its files. /team is open to the whole team.
  if (auth.current?.attributes.webAudience) return scratchWorkspace(await ctx.getSandbox(), ctx.abortSignal);
  return space.kind === "user" ? "/member/workspace" : "/team/workspace";
}

function isTeamSkillsPath(path: string) {
  return path === TEAM_SKILLS_PATH || path.startsWith(TEAM_SKILLS_PATH + "/");
}

/** `team`: /team is open although the turn works in the scratch folder, as in a goal with colleagues. */
export function workspacePath(path: string, directory: string, team = false): string {
  // Eve expands these roots inside the sandbox, after this check.
  if (path.startsWith("~/") || path.startsWith("$HOME/") || (directory === SCRATCH_WORKSPACE && path.startsWith("$EVE_SKILLS_DIR/"))) {
    if (path.split("/").includes("..")) {
      // A home-relative escape has no trusted absolute target yet. Deny it regardless of role.
      const reason = isTeamSkillsPath(posix.resolve("/", path)) ? " " + TEAM_SKILLS_REFUSAL : "";
      throw new Error("That workspace is unavailable in this session. Use an absolute path." + reason);
    }
    return path;
  }
  const absolute = posix.resolve(directory, path);
  if ((directory === SCRATCH_WORKSPACE && !team && /^\/team(?:\/|$)/.test(absolute)) ||
      ([SCRATCH_WORKSPACE, "/team/workspace"].includes(directory) && /^\/(?:member|linked-member)(?:\/|$)/.test(absolute))) {
    throw new Error("That workspace is unavailable in this session.");
  }
  return absolute;
}

// Eve runs sibling tools concurrently in the same model step. Track only live writers.
const workspaceWriters = new Map<string, Set<Promise<boolean>>>();

function writerKey(ctx: ToolContext) {
  return JSON.stringify([ctx.session.id, ctx.session.turn?.id]);
}

function startWriter(ctx: ToolContext) {
  const key = writerKey(ctx);
  const writers = workspaceWriters.get(key) ?? new Set<Promise<boolean>>();
  workspaceWriters.set(key, writers);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  writers.add(promise);
  return (completed: boolean) => {
    resolve(completed);
    writers.delete(promise);
    if (!writers.size) workspaceWriters.delete(key);
  };
}

export async function waitForWorkspaceWriters(ctx: ToolContext) {
  const key = writerKey(ctx);
  for (;;) {
    ctx.abortSignal.throwIfAborted();
    const writers = workspaceWriters.get(key);
    if (!writers) return;
    if ((await Promise.all(writers)).includes(false)) {
      throw new Error("Wait for the generating tool to finish successfully and verify the file before sending.");
    }
  }
}

/** Wait for writers running beside a reader. Returns false when none were running. */
async function siblingWritersSettled(ctx: ToolContext) {
  const writers = workspaceWriters.get(writerKey(ctx));
  if (!writers) return false;
  await Promise.all(writers);
  ctx.abortSignal.throwIfAborted();
  return true;
}

export function withWorkspace<Input, Output>(
  tool: ToolDefinition<Input, Output>,
  fromWorkspace: (input: Input, directory: string, team: boolean) => Input,
  writtenPaths?: (input: Input) => string[],
) {
  return defineTool({
    ...tool,
    async *execute(input, ctx) {
      const finish = writtenPaths || ctx.toolName === "bash" ? startWriter(ctx) : undefined;
      let completed = false;
      try {
        const directory = await workspaceDirectory(ctx);
        const resolved = fromWorkspace(input, directory, !!ctx.session.auth.current?.attributes.webAudience);
        const writesTeamSkills = writtenPaths?.(resolved).some((path) => isTeamSkillsPath(posix.normalize(path)));
        if (writesTeamSkills && !(await canChangeTeamSkills(ctx.session.auth))) throw new Error(await teamSkillsRefusal(ctx.session.auth));
        const result = await Promise.resolve(tool.execute(resolved, ctx)).catch(async (error: unknown) => {
          // The model may read a file in the same step as the command that creates it.
          if (finish || !(await siblingWritersSettled(ctx))) throw error;
          return tool.execute(resolved, ctx);
        });
        if (result && typeof result === "object" && Symbol.asyncIterator in result) {
          yield* result;
          completed = true;
        } else {
          completed = ctx.toolName !== "bash" || (result !== null && typeof result === "object" &&
            "status" in result && result.status === "completed" && "exitCode" in result && result.exitCode === 0);
          yield result as Output;
        }
      } finally {
        finish?.(completed);
      }
    },
  });
}
