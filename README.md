<div align="center">

<img src="apps/web/app/icon.svg" width="88" alt="OpenWaka" />

# OpenWaka

**An open-source AI coworker your whole team shares.**

One agent per team, with shared skills, Docs and connected apps. Everyone chats with it personally, in the browser or on WhatsApp, Telegram or Slack. Deploy it to your own Vercel account in one click.

[![Deploy with Vercel](https://vercel.com/button)](https://openwaka.com/deploy?utm_source=github&utm_medium=readme&utm_campaign=launch)

[Website](https://openwaka.com) · [Architecture](docs/architecture.md) · [Self-host on Vercel](docs/deploy/self-host-on-vercel.md) · [Security](docs/security.md) · [简体中文](README.zh-CN.md)

![Next.js 16](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs)
![Node 26](https://img.shields.io/badge/Node-26-339933?logo=nodedotjs&logoColor=white)
![pnpm 12](https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white)
![Postgres 16+](https://img.shields.io/badge/Postgres-16%2B-4169E1?logo=postgresql&logoColor=white)

</div>

**WhatsApp AI policy.** Before enabling WhatsApp, self-hosters must confirm that Meta’s [WhatsApp Business Solution Terms](https://www.whatsapp.com/legal/business-solution-terms) permit their AI assistant in each market they serve. By default, OpenWaka checks the sender’s country and allows AI chat in the EU, Iceland, Liechtenstein, Norway, Brazil and Türkiye. Setting `WHATSAPP_AI_REGION_RESTRICTION=false` (case-insensitive) disables that check. See the [market list and per-number exceptions](docs/channels.md#ai-region-allow-list).

---

## Why OpenWaka

- **One coworker per team, not one bot per person.** Skills, Docs, files and integrations are set up once and every member's conversations use them.
- **Personal conversations.** Each member talks to it on their own, in web chat or a linked chat app. History never crosses members or teams, even in a shared Slack thread.
- **Meets people where they already chat.** A deployment provides one WhatsApp number and one Telegram bot. Each team connects its own Slack app. Members link their WhatsApp or Telegram account, and Slack matches them by verified email.
- **Works while you're away.** Scheduled tasks run the agent on a timer and post the result back to the conversation.
- **Yours to run.** One open-source Next.js app on your own Vercel, Neon Postgres and Amazon S3 accounts.

<p align="center">
  <img src="docs/images/web-chat.png" width="860" alt="Web chat with Waka: an answer about an order, then a scheduled task's result delivered into the conversation" />
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/scheduled-tasks.png" alt="The Scheduled tasks page with three tasks" /></td>
    <td width="50%"><img src="docs/images/integrations.png" alt="The Integrations page with the connector catalog" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Scheduled tasks</sub></td>
    <td align="center"><sub>Integrations: connectors and custom MCP servers</sub></td>
  </tr>
</table>

## Features

| | |
| --- | --- |
| 💬 **Chat** | Web chat in the console, WhatsApp (Business Platform Cloud API), Telegram and Slack. Members link WhatsApp or Telegram in **Chat apps**. A team admin connects Slack for the team. [Channels](docs/channels.md) |
| 📁 **Files and sandbox** | Team and personal file spaces in object storage. The agent reads, writes and sends files, and runs commands in a sandbox that sees the same files. [Agent](docs/agent.md) |
| 🧩 **Skills** | Team-shared [Agent Skills](https://agentskills.io) folders. Admins upload them, install them from a public repository, or have Waka write one from a conversation. [Skills](docs/skills.md) |
| 📄 **Docs** | Waka publishes write-ups as versioned team Docs, readable by the team or made public, with PDF export. [Published Docs](docs/architecture.md#published-docs) |
| 🔌 **Integrations** | OOMOL connectors for SaaS apps, each account connected for the whole team or privately for one member, and custom remote MCP servers that admins add for the team. [Integrations](docs/integrations.md) |
| ⏰ **Scheduled tasks** | One-off and recurring tasks created in chat or the console. Results go to the task's chat: web chat results appear in the member's conversation, with an email notice when email is set up. WhatsApp results that miss Meta's 24-hour window are held and sent once a notice template brings the member back (optional, needs an approved template). [Scheduled tasks](docs/scheduled-tasks.md) |
| 👥 **Teams** | Better Auth with passwords or email codes, optional Google and AIsa sign-in, roles and invitations. [Auth and teams](docs/auth-and-teams.md) |
| 💳 **Credits** | Prepaid team credits for model usage, with optional Stripe billing. [Billing](docs/billing.md) |
| 🌐 **Localized console** | English, Simplified Chinese and Brazilian Portuguese. |

## Deploy

What happens after you click **Deploy with Vercel** at the top:

1. Vercel copies the repository to your Git account and creates a project with Root Directory `apps/web`.
2. It asks you to add Neon Postgres and Amazon S3 from the Vercel Marketplace. They supply the database and storage environment variables; nothing else is required to build.
   - **Known Vercel one-click quirk:** Neon now also sets `AWS_REGION`, and Vercel's one-click clone currently omits the `WAKA` prefix when connecting Amazon S3, so the first build can stop with missing `WAKA_S3_*` variables. If that happens, open **Vercel Dashboard → Storage → `aws-s3-*` → Connect Project**, enter **`WAKA`** as the connection name, and click **Redeploy** ([details](docs/deploy/self-host-on-vercel.md#recover-an-existing-s3-connection)).
3. The build applies the database migrations and deploys. Open the production URL and create the first account. Password sign-up works without email setup, and the web chat at `/chat` needs no chat app.
4. Before the agent can reply, the Vercel team needs AI Gateway credits. Every model call goes through Vercel AI Gateway, which the deployment reaches with the project's OIDC identity (no API key to set). On a new Vercel account, add a payment card in **AI Gateway** first. Until then, chat shows: "Waka’s AI needs a payment method before it can reply."
5. Optional: connect WhatsApp, Telegram or Slack, and set up email for sign-in codes and invitations.

Details for each step: [Self-host on Vercel](docs/deploy/self-host-on-vercel.md) · [Environment variables](docs/deploy/env.md)

## Requirements and limits

OpenWaka is built for Vercel and tested only there. A deployment uses these Vercel services:

| Service | Used for | Outside Vercel |
| --- | --- | --- |
| Vercel Sandbox | The agent's `bash` and file tools, with team and member files mounted from S3 | Docker runs the sandbox, with only its own `/workspace`. Team and member files are not mounted. |
| AI Gateway | Every model call; `WAKA_MODEL` is an AI Gateway model ID | Needs `AI_GATEWAY_API_KEY`. There is no direct provider option. |
| OIDC | AI Gateway access, the AWS role for S3, the plan that sets the scheduled-task cadence | Not available. |
| AWS integration (S3) | Team and member files, skills, published Docs | Any S3 bucket with standard AWS credentials, or a local directory. |
| Vercel Schedules | Running scheduled tasks | The dev server runs them while it is up. |
| BotID and WAF | Bot checks and IP rate limits on sign-in endpoints ([details](docs/auth-and-teams.md#rate-limiting-and-bot-protection)) | Not available. |

Running a production build on another host (a container, a VPS or another cloud) is not supported. Local development replaces Vercel Sandbox with Docker and S3 with a local directory, and still needs an AI Gateway key for model replies.

## FAQ

### Why Vercel only? Can I run it with Docker or on a VPS?

Not in production. The agent runs on Vercel's platform, not only on Next.js:

- [Eve](https://www.npmjs.com/package/eve), Vercel's agent framework, runs every turn as a durable session on Vercel Workflow and runs scheduled tasks as Vercel Schedules ([Architecture](docs/architecture.md)).
- Vercel Sandbox runs the agent's `bash` and file tools, with team and member files mounted from S3 ([sandbox.ts](apps/web/agent/sandbox.ts)).
- AI Gateway handles every model call, and the project's OIDC identity signs in to AI Gateway and to the AWS role for S3.
- Neon Postgres and Amazon S3 come in through the Vercel Marketplace, and BotID and the Vercel WAF protect the sign-in endpoints.

[Requirements and limits](#requirements-and-limits) lists what each one does and what replaces it outside Vercel. Local development already runs without most of them: Docker provides Postgres and the sandbox, a local directory replaces S3, and the dev server runs scheduled tasks while it is up ([Run locally](#run-locally), [Testing](docs/testing.md)). A production setup elsewhere would need a host for Eve's durable sessions and schedules, a sandbox that mounts team and member files, model access through an AI Gateway key, and S3 credentials without OIDC. Support for that is not planned yet; open an issue or discussion if you need it.

## Run locally

You need:

- Node.js 26 and pnpm 12.25.1.
- Docker, for Postgres and for the agent's sandbox.
- PostgreSQL 16 or newer on `localhost:5432`. With Docker:

  ```bash
  docker run -d --name waka-postgres -p 5432:5432 \
    -e POSTGRES_USER=waka -e POSTGRES_PASSWORD=waka -e POSTGRES_DB=waka postgres:16
  ```

- An [AI Gateway API key](https://vercel.com/docs/ai-gateway) for model replies. Without it the console works but the agent cannot answer.

```bash
pnpm install --frozen-lockfile
pnpm dev:all                  # http://localhost:3000
```

`pnpm dev:all` creates the root `.env` from `.env.example` with a random `BETTER_AUTH_SECRET`, creates the database, applies migrations, stores workspace files in `.data/blobs` unless S3 is configured, and starts the app. Use it for later runs too. Then:

1. Add `AI_GATEWAY_API_KEY=...` to the root `.env` and restart `pnpm dev:all`.
2. Open <http://localhost:3000/login> and create an account. Password sign-in works without email setup.

Root scripts load the repository-root `.env`; keep it there rather than in `apps/web`. [Run locally](docs/deploy/self-host-on-vercel.md#run-locally)

## Development

```bash
pnpm lint        # ESLint for web, type checks for packages
pnpm typecheck   # TypeScript
pnpm test        # unit and integration tests on disposable databases
pnpm e2e         # end-to-end flows on a local stack with fake services
pnpm build       # production build
```

See [Testing](docs/testing.md).

## Project structure

```
apps/web/                   Next.js console and API
apps/web/agent/             Eve agent: channels, tools, skills, schedules, sandbox
packages/db/                Drizzle schema, migrations, storage and data access
packages/connector-client/  OOMOL connector client
docs/                       Documentation
scripts/                    Dev, test, e2e and build scripts
```

## Documentation

| Topic | Page |
| --- | --- |
| Components, request flow, data model | [Architecture](docs/architecture.md) |
| The agent: prompt, tools, files, sandbox | [Agent](docs/agent.md) |
| Web chat, WhatsApp, Telegram, Slack | [Channels](docs/channels.md) |
| Skills | [Skills](docs/skills.md) |
| Connectors and custom MCP servers | [Integrations](docs/integrations.md) |
| Scheduled tasks | [Scheduled tasks](docs/scheduled-tasks.md) |
| Sign-in, teams, roles, invitations | [Auth and teams](docs/auth-and-teams.md) |
| Credits and Stripe | [Billing](docs/billing.md) |
| What leaves your deployment, and the off-by-default telemetry switches | [Privacy and telemetry](docs/privacy.md) |
| Telemetry and product analytics | [Observability](docs/observability.md) |
| What the agent can do, approvals, sandbox, credentials | [Security overview](docs/security.md) |
| Deploying and configuration | [Self-host on Vercel](docs/deploy/self-host-on-vercel.md) · [Environment variables](docs/deploy/env.md) |
| Tests and checks | [Testing](docs/testing.md) |
| Notes for coding agents | [AGENTS.md](AGENTS.md) |

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

[OpenWaka License](LICENSE): the Apache License 2.0 with two additional conditions. Running more than one team in one deployment needs written permission from AIsa. When you use the web frontend, keep the Waka logo and copyright information. Third-party code and assets keep their own licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

<div align="center">
<sub>Built by <a href="https://aisa.one">AIsa</a>.</sub>
</div>
