import { IntegrationView } from "@/components/unified-integrations";

export default async function ConnectorServicePage({ params }: { params: Promise<{ service: string }> }) {
  const { service } = await params;
  return <IntegrationView service={service} />;
}
