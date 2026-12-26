import { saveChatCredentials } from "@/lib/api/chat-connect";

export const dynamic = "force-dynamic";

/** Saves the API key or other values entered on the page of a chat link. */
export async function POST(request: Request) {
  return saveChatCredentials(request);
}
