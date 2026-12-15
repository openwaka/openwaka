const DISCORD_INVITE_URL = "https://discord.gg/2gqB7tdAzh";

/** `/discord`: redirects to the OpenWaka community Discord server. */
export function GET() {
  return new Response(null, {
    status: 302,
    headers: {
      Location: DISCORD_INVITE_URL,
      "Cache-Control": "public, max-age=300",
    },
  });
}

export const HEAD = GET;
