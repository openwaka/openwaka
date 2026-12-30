// Match links in prose and JSON, including escaped slashes, up to a quote, the next list entry or the destination of a Markdown link.
const linkInText = /(?:(?:https?|whatsapp):(?:\\?\/){2}|(?:api\.telegram\.org(?::\d+)?)?\\?\/)(?:(?!(?:,|\]?\()(?:(?:https?|whatsapp):|\\?\/))(?:\\\/|[^\s<>"'“”‘’«»\\]))*/gi;
const sensitiveQuery = /^(?:code|state|key|api[_-]?key|otp|rlkey|client_secret|password|token(?:_v\d+)?|access_token|refresh_token|id_token|signature|sig|x-amz-.+|x-goog-.+)$/i;

function sensitiveParams(suffix: string) {
  return suffix.split(/[?#]/).some(part => [...new URLSearchParams(part).keys()].some(key => sensitiveQuery.test(key)));
}

export function scrubTraceUrl(link: string, target: "web" | "agent", stripAllQueries = false): string {
  const cut = link.search(/[?#]/);
  const base = cut < 0 ? link : link.slice(0, cut);
  const origin = base.match(/^(?:(?:[a-z]+:)?\/\/[^/]*|api\.telegram\.org(?::\d+)?(?=\/))/i)?.[0] ?? "";
  const cleanOrigin = origin.replace(/^((?:[a-z]+:)?\/\/).*@/i, "$1");
  const path = base.slice(origin.length);
  const telegram = /^(?:(?:https?:)?\/\/)?api\.telegram\.org(?::\d+)?$/i.test(cleanOrigin);
  const bot = telegram ? /^(\/(?:file\/)?bot)[^/]+/i : /^(\/(?:file\/)?bot)\d+(?::|%3a)[^/]+/i;
  let cleanPath = path.replace(bot, "$1[redacted]")
    .replace(/^(\/(?:api\/)?webhook-setup\/)[^/]+/i, "$1[redacted]")
    .replace(/^(\/welcome\/)[^/]+/i, "$1[redacted]");
  if (target === "web") {
    cleanPath = cleanPath.replace(/^(\/(?:(?:api\/)?join|connect|(?:api\/)?connect-api|(?:api\/)?comment-reply|(?:api\/)?approvals)\/)[^/]+/i, "$1[token]")
      .replace(/^(\/(?:invite|api\/invitations|p|api\/docs)\/)[^/]+/i, "$1[id]");
  } else {
    cleanPath = cleanPath.replace(/(\/(?:join|invite)\/)[^/]+/gi, "$1[redacted]")
      .replace(/^(\/(?:connect|(?:api\/)?connect-api|(?:api\/)?comment-reply|(?:api\/)?approvals|api\/invitations)\/)[^/]+/i, "$1[redacted]");
  }
  const clean = cleanOrigin + cleanPath;
  if (cut < 0 || stripAllQueries || cleanPath !== path) return clean;
  const suffix = link.slice(cut);
  const url = URL.parse(link, "https://trace.invalid");
  const binding = url && (["wa.me", "api.whatsapp.com", "web.whatsapp.com", "t.me"].includes(url.hostname) || url.protocol === "whatsapp:");
  const sensitiveRoute = /\/(?:join|invite|oauth|oauth2|callback)(?:\/|$)/i.test(url?.pathname ?? path);
  const embeddedCredential = /(?:\/|%2f)(?:welcome|join|invite|connect|(?:api\/)?connect-api|(?:api\/)?comment-reply|(?:api\/)?approvals|webhook-setup|api\/invitations)(?:\/|%2f)|\/(?:file\/)?bot\d+(?::|%3a)/i.test(suffix);
  if (binding || sensitiveRoute || embeddedCredential || sensitiveParams(suffix)) return clean;
  return clean + suffix;
}

export function scrubTraceText(text: string, target: "web" | "agent", stripAllQueries = false): string {
  return text.replace(linkInText, (raw: string, offset: number) => {
    const closing = text[offset - 1] === "(" && raw.endsWith(")") ? ")" : "";
    const link = (closing ? raw.slice(0, -1) : raw).replaceAll("\\/", "/");
    const clean = scrubTraceUrl(link, target, stripAllQueries);
    if (clean === link) return raw;
    return (raw.includes("\\/") ? clean.replaceAll("/", "\\/") : clean) + closing;
  });
}
