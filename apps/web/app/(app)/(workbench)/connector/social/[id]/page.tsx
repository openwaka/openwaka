import { ServiceAccountPage } from "@/components/unified-integrations";

export default async function SocialAccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ServiceAccountPage source="social" targetId={id} />;
}
