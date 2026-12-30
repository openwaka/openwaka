import { dkimVerify } from "mailauth/lib/dkim/verify";
import { parseDmarcRecord } from "mailauth/lib/dmarc/get-dmarc-record";
import { Resolver } from "node:dns/promises";

function matchesWorkspace(signer: string | undefined, domain: string) {
  // Workspace flattens dots to hyphens. Only a single separator is unambiguous:
  // mail.example.org and mail-example.org would both become mail-example-org.
  const workspace = signer?.match(/^([a-z0-9]+)-([a-z]{2,})\.\d{8}\.gappssmtp\.com$/);
  return !!workspace && domain === `${workspace[1]}.${workspace[2]}`;
}

async function allowsWorkspaceSignature(domain: string, resolver: Resolver) {
  // mailauth's policy discovery treats duplicate or invalid records as absent.
  // Only a missing record or an explicit p=none permits this exception.
  const timeout = Promise.withResolvers<false>();
  const timer = setTimeout(() => {
    timeout.resolve(false);
    resolver.cancel();
  }, 750);
  try {
    const records = await Promise.race([resolver.resolveTxt("_dmarc." + domain), timeout.promise]);
    if (!records) return false;
    if (!records.length) return true;
    if (records.length !== 1) return false;
    const txt = records[0]!.join("").trim();
    // The parser expects a version tag first and silently skips malformed fragments.
    const tags = txt.replace(/;$/, "").split(";");
    if (!/^[vV]\s*=/.test(txt) || !tags.every(tag => /^[a-z][a-z0-9_]*\s*=\s*\S/i.test(tag.trim()))) return false;
    const warnings = new Set<string>();
    const record = parseDmarcRecord(txt, { warnings });
    return !warnings.size && record?.v === "DMARC1" && record.p === "none";
  } catch (error) {
    return ["ENOTFOUND", "ENODATA"].includes((error as NodeJS.ErrnoException).code ?? "");
  } finally {
    clearTimeout(timer);
  }
}

// Resend's verdicts have no signing domain. Only the original bytes can prove which
// signature passed. Neither Authentication-Results nor Return-Path proves alignment.
export async function hasAlignedDkim(raw: Buffer, from: string, resolver = new Resolver({ timeout: 1500, tries: 1 })) {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    resolver.cancel();
  }, 3000);
  try {
    const result = await dkimVerify(raw, {
      strict: true, maxSignatures: 4,
      resolver: async name => {
        if (timedOut) throw new Error("DNS timeout");
        try {
          return await resolver.resolveTxt(name);
        } catch (error) {
          if (["ETIMEOUT", "ECANCELLED"].includes((error as NodeJS.ErrnoException).code ?? "")) timedOut = true;
          throw error;
        }
      },
    });
    if (timedOut || result.fromFields !== 1 || result.fromSyntax !== "valid" || result.headerFrom.length !== 1 ||
      result.headerFrom[0]?.toLowerCase() !== from) return false;
    const domain = from.slice(from.lastIndexOf("@") + 1);
    // Do not let an unsigned header redirect a thread or supply instructions to the model.
    const relevant = ["from", "subject", "to", "cc", "message-id", "in-reply-to", "references"];
    const fields = result.headers?.parsed.filter(h => relevant.includes(h.key)).map(h => h.key);
    if (!fields?.includes("from") || !(fields.includes("to") || fields.includes("cc")) || new Set(fields).size !== fields.length) return false;
    let workspace = false;
    for (const signature of result.results) {
      const signed = signature.signingHeaders?.keys.toLowerCase().split(/:\s*/);
      if (signature.status.result !== "pass" || !signature.signatureTimeValid ||
        signature.canonBodyLengthLimited !== false || !fields.every(key => signed?.includes(key))) continue;
      const signer = signature.signingDomain?.toLowerCase();
      if (signer === domain) return true;
      if (matchesWorkspace(signer, domain)) workspace = true;
    }
    return workspace && await allowsWorkspaceSignature(domain, resolver);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
