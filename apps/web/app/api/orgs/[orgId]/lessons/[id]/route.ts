import { lessonDraft } from "@/lib/api/lesson-draft";

async function handle(request: Request, context: { params: Promise<{ orgId: string; id: string }> }) {
  const { orgId, id } = await context.params;
  return lessonDraft(request, orgId, id);
}

export { handle as GET, handle as PUT, handle as POST };
