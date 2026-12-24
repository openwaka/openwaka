import { AdminApprovalResultView } from "../connect-view";

/** Where Microsoft sends an administrator after an approval link (proxy.ts). Public, and only shows what Microsoft answered. */
export default async function AdminApprovalPage({ searchParams }: { searchParams: Promise<{ approved?: string | string[] }> }) {
  return <AdminApprovalResultView approved={(await searchParams).approved === "1"} />;
}
