import { workspaceFiles } from "@/lib/api/workspace-files";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  return workspaceFiles(request, (await params).orgId, true);
}
