import { dkimVerify } from "mailauth/lib/dkim/verify";
import { Resolver } from "node:dns/promises";

function matchesSenderDomain(signer: string | undefined, domain: string) {
  if (signer === domain) return true;
  // Workspace flattens dots to hyphens. Only a single separator is unambiguous:
  // mail.example.org and mail-example.org would both become mail-example-org.
  const workspace = signer?.match(/^([a-z0-9]+)-([a-z]{2,})\.\d{8}\.gappssmtp\.com$/);
  return !!workspace && domain === `${workspace[1]}.${workspace[2]}`;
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
    return result.results.some(signature => {
      const signed = signature.signingHeaders?.keys.toLowerCase().split(/:\s*/);
      return signature.status.result === "pass" && signature.signatureTimeValid &&
        signature.canonBodyLengthLimited === false && matchesSenderDomain(signature.signingDomain?.toLowerCase(), domain) &&
        fields.every(key => signed?.includes(key));
    });
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
