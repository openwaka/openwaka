"use client";

import { useState } from "react";
import { useLocale } from "@/lib/i18n";
import { useCopy } from "@/lib/use-copy";
import { Button } from "./ui/button";

/** Never include a token in the address, even when the sender uses query authentication. */
export function WebhookGuide({ url, shared, credential }: { url: string; shared: boolean; credential?: string }) {
  const { t } = useLocale();
  const { copy, copied } = useCopy();
  const [failed, setFailed] = useState(false);
  const clean = new URL(url);
  clean.search = "";
  clean.hash = "";
  const variable = shared ? "WAKA_TOKEN" : "WAKA_SECRET";
  const example = (key?: string) => [
    "# " + t("eventExampleNote"),
    "# " + (key ? t("eventPrivate") : t("eventVariable", { variable })),
    "import hashlib, hmac, json, os, urllib.request, uuid",
    "url = " + JSON.stringify(clean.href),
    "key = " + (key ? JSON.stringify(key) : 'os.environ["' + variable + '"]'),
    'body = json.dumps({"order": "A-7", "amount": 1200}).encode()',
    "# " + t("eventRetryNote"),
    'event_id = os.getenv("WAKA_EVENT_ID") or str(uuid.uuid4())',
    'print("WAKA_EVENT_ID=" + event_id, flush=True)',
    'headers = {"Content-Type": "application/json", "X-Waka-Event-Id": event_id}',
    shared ? 'headers["Authorization"] = "Bearer " + key'
      : 'headers["X-Waka-Signature"] = "sha256=" + hmac.new(key.encode(), body, hashlib.sha256).hexdigest()',
    'request = urllib.request.Request(url, data=body, headers=headers, method="POST")',
    "with urllib.request.urlopen(request, timeout=30) as response:",
    "    print(response.status)",
  ].join("\n");
  async function write(key?: string) {
    setFailed(!await copy(example(key), key ? "full" : "guide"));
  }
  return <div className="space-y-2 text-sm">
    <p>{t("eventExampleNote")}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => void write()}>{t(copied === "guide" ? "chatCopied" : "eventCopyGuide")}</Button>
      {credential && <Button size="sm" onClick={() => void write(credential)}>{t(copied === "full" ? "chatCopied" : "eventCopyAll")}</Button>}
    </div>
    {failed && <p role="alert">{t("errorGeneric")}</p>}
    <details>
      <summary className="cursor-pointer text-primary">Python 3 · {shared ? "Bearer" : "HMAC-SHA256"}</summary>
      <pre className="mt-2 overflow-auto rounded-md bg-background p-3 text-xs">{example()}</pre>
    </details>
    <details><summary className="cursor-pointer">{t("eventHelp")}</summary><p>{t("eventHttp")}</p></details>
  </div>;
}
