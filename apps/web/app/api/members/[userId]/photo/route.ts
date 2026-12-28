import { readMemberPhoto } from "@/lib/api/member-photo";

export async function GET(request: Request, context: { params: Promise<{ userId: string }> }) {
  return readMemberPhoto(request, (await context.params).userId);
}
