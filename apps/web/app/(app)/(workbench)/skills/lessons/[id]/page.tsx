import { LessonEditor } from "@/components/lesson-editor";

export default async function LessonPage({ params }: { params: Promise<{ id: string }> }) {
  return <LessonEditor id={(await params).id} />;
}
