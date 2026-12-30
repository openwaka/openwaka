import { siteOtpResponse } from "@/lib/api/site-otp";

export async function POST(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  return siteOtpResponse(request, (await params).docId);
}
