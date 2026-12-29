/** A single same-tab handoff. No file content or instructions in URLs or persistent browser storage. */
type Handoff = { orgId: string; userId: string; file: File; prompt: string };
let pending: (Handoff & { nonce: string }) | undefined;

export function stageChatFile(input: Handoff) {
  const nonce = crypto.randomUUID();
  pending = { ...input, nonce };
  setTimeout(() => { if (pending?.nonce === nonce) pending = undefined; }, 60_000);
  return "/chat#attach-" + nonce;
}

export function takeChatFile(hash: string, orgId: string, userId: string) {
  if (!pending || hash !== "#attach-" + pending.nonce) return;
  const file = pending;
  pending = undefined;
  if (orgId === file.orgId && userId === file.userId) return file;
}

export function hasChatFile(orgId: string | null) {
  return typeof window !== "undefined" && !!pending && orgId === pending.orgId && location.hash === "#attach-" + pending.nonce;
}
