export function transient(failure: number | "network" | undefined) {
  return failure === "network" || failure === 429 ||
    (typeof failure === "number" && failure >= 500 && failure < 600);
}

export async function retryDelay(response: Response | undefined, channel: string) {
  const header = response?.headers.get("retry-after")?.trim();
  let milliseconds = header ? Number(header) * 1_000 : NaN;
  if (header && Number.isNaN(milliseconds)) milliseconds = Date.parse(header) - Date.now();
  if (Number.isNaN(milliseconds) && channel === "telegram" && response?.status === 429) {
    const body = await response.json().catch(() => null);
    if (typeof body?.parameters?.retry_after === "number") milliseconds = body.parameters.retry_after * 1_000;
  } else {
    void response?.body?.cancel().catch(() => {});
  }
  return Number.isNaN(milliseconds) ? 500 : Math.min(3_000, Math.max(0, milliseconds));
}
