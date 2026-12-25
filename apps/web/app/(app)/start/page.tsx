import { PickPage } from "./pick-page";

export const dynamic = "force-dynamic";

/** Where someone who comes from an ad goes on after signing in: they pick what they want to see every morning. */
export default async function StartPage({ searchParams }: { searchParams: Promise<{ slack?: string | string[] }> }) {
  const { slack } = await searchParams;
  return <PickPage slack={typeof slack === "string" ? slack : undefined} />;
}
