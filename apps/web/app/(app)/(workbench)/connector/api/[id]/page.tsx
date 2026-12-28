import { CustomApiDetail } from "@/components/custom-api-detail";

export default async function CustomApiPage({ params }: { params: Promise<{ id: string }> }) {
  return <CustomApiDetail id={(await params).id} />;
}
