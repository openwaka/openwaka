// The SDK expects __Secure- names internally. On shared domains only the browser-enforced
// __Host- form is trustworthy: a sibling can set a Domain cookie with a __Secure- name.
const sdk = "__Secure-neon-auth";
const host = "__Host-neon-auth";

export function hostCookies<R extends Request, Args extends unknown[]>(handle: (request: R, ...args: Args) => Promise<Response>) {
  return async (request: R, ...args: Args) => {
    // Keep existing sessions on Vercel's public suffix, including previews.
    if (new URL(request.url).hostname.endsWith(".vercel.app")) return handle(request, ...args);
    const cookies = (request.headers.get("cookie") ?? "").split(";").map(c => c.trim())
      .filter(c => c && !c.startsWith(sdk))
      .map(c => c.startsWith(host + ".") ? sdk + c.slice(host.length) : c);
    request.headers.set("cookie", cookies.join("; "));
    const response = await handle(request, ...args);
    const values = response.headers.getSetCookie();
    response.headers.delete("set-cookie");
    for (const value of values) {
      if (!value.startsWith(sdk + ".")) {
        response.headers.append("set-cookie", value);
        continue;
      }
      const attributes = value.slice(sdk.length).replace(/;\s*(?:(?:domain|path)=[^;]*|secure|httponly)(?=;|$)/gi, "");
      response.headers.append("set-cookie", host + attributes + "; Path=/; Secure; HttpOnly");
    }
    return response;
  };
}
