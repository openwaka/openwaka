# Discord Gateway relay

Run one relay per bot. It forwards ordinary messages to Eve at `/eve/v1/discord/gateway`. Two relays can produce duplicate turns. Discord sends slash commands and button clicks directly to the app's public **Interactions Endpoint URL** at `/eve/v1/discord`. Register commands such as `/ask` with a string option named `message` in your Discord application.

Configure the [web app](../../../docs/deploy/env.md#discord) and enable the team flag. The relay needs only `DISCORD_BOT_TOKEN` and a destination. Missing or blank tokens disable it and exit successfully. Leave `DISCORD_MESSAGE_CONTENT_INTENT` unset for DMs and mentions. To receive text in unmentioned thread replies, first enable **Message Content Intent** under Bot in the Discord Developer Portal, then set the variable to `true`.

## Local development

Start the app on port 3000. In another shell, from `apps/web`, export the development bot token or set it in `.env.local` and run `pnpm dev:discord-relay`. This targets `http://localhost:3000`. For a different local port run `EVE_URL=http://localhost:3001 node daemon/main.ts` with the token exported. Eve accepts unsigned relay traffic only in local development. Keep the dev server private.

## Docker

From `apps/web/daemon`, with the token exported, run the following on a Linux host running the local dev server.

```sh
docker build -t openwaka-discord-relay .
docker run --rm --network host -e DISCORD_BOT_TOKEN -e DISCORD_MESSAGE_CONTENT_INTENT \
  -e EVE_URL=http://localhost:3000 openwaka-discord-relay
```

The image runs TypeScript directly on Node 22.18 or newer. Eve 1.16 declares Node 24+ support. Use the web project's Node version for local development. A standalone container does not receive Vercel OIDC credentials automatically.

## Vercel Daemons

On a project with Daemons available, merge this optional entry into `apps/web/vercel.json` and deploy. Choose one region and one instance. Leave `EVE_URL` unset so Eve uses `VERCEL_PROJECT_PRODUCTION_URL` and the project's runtime OIDC token. Keep the bot token in the project's environment. The default web deployment does not provision a daemon.

```json
{
  "daemons": {
    "discord-gateway": {
      "root": "daemon",
      "entrypoint": "Dockerfile",
      "instances": { "iad1": 1 }
    }
  }
}
```
