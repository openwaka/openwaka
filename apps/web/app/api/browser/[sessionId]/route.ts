import { answerLiveBrowser } from "@/lib/api/browser";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  return answerLiveBrowser(request, (await params).sessionId);
}
