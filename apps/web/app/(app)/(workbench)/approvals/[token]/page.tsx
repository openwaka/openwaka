import { EmailApprovalView } from "@/components/email-approval-view";

export default async function EmailApprovalPage({ params }: { params: Promise<{ token: string }> }) {
  return <EmailApprovalView token={(await params).token} />;
}
