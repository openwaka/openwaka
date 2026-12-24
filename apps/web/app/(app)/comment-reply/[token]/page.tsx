import { CommentReply } from "./comment-reply";

export const metadata = { referrer: "no-referrer" };

export default async function CommentReplyPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <CommentReply key={token} token={token} />;
}
