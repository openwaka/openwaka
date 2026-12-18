import { db } from "@waka/db";
import { creatorConfig, saveCreatorPost } from "@/lib/api/creator-lark";
import { creatorRequest } from "@/lib/api/creator-program";
import { getAuth } from "@/lib/auth/auth";
import { appBaseURL } from "@/lib/auth/origin";

export const runtime = "nodejs";

async function account(request: Request) {
  if (!request.headers.get("cookie")) return null;
  const session = await (await getAuth()).api.getSession({
    headers: request.headers, query: { disableCookieCache: true },
  });
  if (!session?.user?.id || !session.user.email) return null;
  const rows = await db.query.member.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "asc", organizationId: "asc" },
    columns: { organizationId: true },
    with: { organization: { columns: { id: true, name: true } } },
  });
  return { userId: session.user.id, email: session.user.email, workspaces: rows.map(row => row.organization) };
}

async function handle(request: Request) {
  const config = creatorConfig();
  if (!config && process.env.NODE_ENV === "production") return new Response(null, { status: 404 });
  return creatorRequest(request, {
    origin: new URL(appBaseURL() || request.url).origin,
    account, save: config ? entry => saveCreatorPost(config, entry) : undefined,
  });
}

export { handle as GET, handle as POST };
