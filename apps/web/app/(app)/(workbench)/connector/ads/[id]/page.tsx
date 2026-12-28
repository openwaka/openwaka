import { ServiceAccountPage } from "@/components/unified-integrations";

export default async function AdAccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ServiceAccountPage source="ads" targetId={id} />;
}
