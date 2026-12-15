import { permanentRedirect } from "next/navigation";

export default async function BotsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(name, item);
  }
  permanentRedirect(query.size ? `/channels?${query}` : "/channels");
}
