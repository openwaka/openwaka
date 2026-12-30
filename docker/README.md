# Run with Docker Compose

[`docker/docker-compose.yaml`](docker-compose.yaml) runs OpenWaka on one machine: the web app and the Eve agent, PostgreSQL, S3-compatible storage and a Docker daemon for the agent's sandbox. It is for local trial and evaluation. Production deployments run on Vercel ([Self-host on Vercel](../docs/deploy/self-host-on-vercel.md)); [Limits](#limits) lists what this stack does not do.

## Requirements

- Docker with Compose 2.24 or newer, on a host that allows privileged containers (the sandbox daemon is one). The stack is checked on Linux x86-64.
- Network access on the first start, to build the image, pull the service images and install the sandbox's packages.
- About 10 GB of free disk for the images, the build and the sandbox template. The app image alone is about 3 GB.
- A [Vercel AI Gateway API key](https://vercel.com/docs/ai-gateway) for model replies. Without it the app starts and chat turns fail.

## Start

```bash
git clone https://github.com/setall-ai/openwaka.git
cd openwaka/docker
cp .env.example .env          # set AI_GATEWAY_API_KEY
docker compose up -d
docker compose logs -f web    # wait for "start OpenWaka"
```

Open <http://localhost:3000/login> and create the first account. Password sign-up needs no email setup, and the first account creates the deployment's team ([Auth and teams](../docs/auth-and-teams.md#first-account-default-team-and-sign-ups)).

The first start takes several minutes: Compose builds the image from the checkout, then the `web` container pulls Eve's sandbox image and installs the workspace packages into the agent's sandbox template ([`sandbox.ts`](../apps/web/agent/sandbox.ts)). Later starts reuse both and take about 20 seconds.

`node docker/smoke.mjs` checks a running stack without a model and changes nothing: the app and the agent answer, and the sandbox template has its packages. `--account` also signs up an account, creates the team on a new stack and reads an uploaded file back from storage. Use it only on a stack you will delete, as CI does: the account stays, and on a new stack it owns the deployment's one team.

## Services

| Service | Image | What it does |
| --- | --- | --- |
| `init` | The app image | Runs once before the others: creates the stack's [secrets](#secrets) and gives the app user its volumes. |
| `db` | `postgres:16-alpine` | The application database. |
| `storage` | `chrislusf/seaweedfs` | S3-compatible storage for team and member files, skills and published Docs ([object-store.ts](../packages/db/src/object-store.ts)). |
| `sandbox` | `docker:29-dind` | The Docker daemon that runs one container per agent session. See [Sandbox](#sandbox). |
| `web` | The app image, built from the [`Dockerfile`](../Dockerfile) | The Next.js app on port 3000 and the Eve agent it starts. |

Only `web` publishes a port, bound to `127.0.0.1` unless `WAKA_BIND` says otherwise. Keep it that way for `storage`: its admin, filer and volume ports take no credentials.

### How `web` starts

[`docker/entrypoint.mjs`](entrypoint.mjs) runs these steps on every start:

1. Read the stack's secrets and fill in the variables `.env` leaves unset ([Configuration](#configuration)).
2. Apply database migrations ([`migrate.mjs`](../packages/db/scripts/migrate.mjs)).
3. Run `eve build`. Eve records the sandbox template of a build on the Docker daemon the agent will use and never prepares one at run time, so the agent is built here against the `sandbox` daemon rather than in the image, where no daemon is reachable.
4. Run `next start`, which serves the app and starts the agent on `127.0.0.1:4274` inside the container.

A failed step stops the container, and Compose starts it again, so a step that keeps failing shows as a restarting `web` with the reason in `docker compose logs web`. `docker compose run --rm web <command>` runs a command with the same environment, for example `pnpm credits:grant`.

## Configuration

Everything in `docker/.env` reaches the app, so any variable in [Environment variables](../docs/deploy/env.md) can be set there. [`docker/.env.example`](.env.example) lists the ones a trial needs. All are optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `AI_GATEWAY_API_KEY` | (unset) | Vercel AI Gateway key for model calls. |
| `WAKA_MODEL` | `anthropic/claude-sonnet-5.6` | AI Gateway model ID, or the model ID of `WAKA_MODEL_BASE_URL`. |
| `WAKA_MODEL_BASE_URL` | (unset) | A custom OpenAI-compatible endpoint instead of the AI Gateway. Also set `WAKA_MODEL`, `WAKA_MODEL_CONTEXT_TOKENS` and, if needed, `WAKA_MODEL_API_KEY`. [Limits](../docs/deploy/env.md). |
| `WAKA_BIND` | `127.0.0.1` | Host address the app listens on. `0.0.0.0` exposes it to the network over plain HTTP. |
| `WAKA_PORT` | `3000` | Host port. |
| `BETTER_AUTH_URL` | `http://localhost:${WAKA_PORT}` | Public origin of the app. Set it when the app is opened at another address. The image build reads the same value for prerendered pages: after changing it or `WAKA_PORT`, start with `docker compose up -d --build`. |
| `WAKA_IMAGE` | `openwaka:local` | Name of the app image Compose builds and runs. |

The stack sets these itself. A value in `.env` replaces the bundled service for that connection, which then keeps running unused:

| Variable | Stack value |
| --- | --- |
| `DATABASE_URL` | The `db` service, with the generated password. For an external database set `DATABASE_URL_UNPOOLED` as well, or leave it out: migrations run on it when it is set ([`migrate.mjs`](../packages/db/scripts/migrate.mjs)). |
| `BETTER_AUTH_SECRET` | The generated auth secret. |
| `S3_BUCKET_NAME`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `WAKA_S3_ENDPOINT`, `WAKA_S3_FORCE_PATH_STYLE` | The `storage` service and its bucket `waka`, with the generated keys. Set as a unit, and only when `.env` sets none of `S3_BUCKET_NAME`, `WAKA_S3_BUCKET_NAME`, `WAKA_AWS_REGION`, `WAKA_AWS_ROLE_ARN` and `WAKA_LOCAL_BLOB_DIR`, which select the app's storage ([`s3-env.ts`](../packages/db/src/s3-env.ts)). |

Three settings are refused: `RESEND_API_KEY` (see [Limits](#limits)), `DATABASE_URL_UNPOOLED` without `DATABASE_URL`, which would migrate one database and run the app on another, and an incomplete `WAKA_MODEL_BASE_URL` or one combined with `WAKA_BILLING=1`, which would answer every request with HTTP 500. `web` prints what to change, never a value, and exits with code 78, and Compose keeps restarting it until `docker/.env` is fixed.

### Secrets

`init` generates four values on the first start and stores them in the `secrets` volume: the PostgreSQL password, the auth secret, and the storage access and secret keys. They are not written in the Compose file or in `.env`, and later starts keep them. Each service reads the files it needs from a read-only mount. `docker compose down -v` deletes them together with all data.

## Sandbox

The agent's `bash` and file tools run in Docker containers started by the `sandbox` service, one per chat session, from the template that `eve build` prepared.

- `web` reaches the daemon through a Unix socket in a shared volume. The daemon listens on no TCP port, and the socket belongs to the app user's group.
- `sandbox` is on its own network. Sandbox containers reach the internet. They reach neither the database nor the storage service, which publish no port, nor the app while `WAKA_BIND` is `127.0.0.1`. With `WAKA_BIND` on another address, the app's port is open to them through the host, as it is to every client on that network.
- The daemon runs privileged, and a session's isolation is that of a Docker container, not of a Vercel Sandbox virtual machine. Run the stack on a machine where you accept that for the code the agent writes.
- A sandbox has only its own `/workspace`. Team and member files are not mounted, and files a session writes are not shared with other sessions or shown in the console, as in [local development](../docs/agent.md#files-and-sandbox). Files uploaded in the console and web chat go to `storage`.

## Data

| Volume | Holds |
| --- | --- |
| `secrets` | The generated [secrets](#secrets). |
| `db_data` | The PostgreSQL data directory. |
| `storage_data` | Workspace files, skills and published Docs. |
| `agent_sessions` | The agent's durable sessions: Eve's local Workflow world, `apps/web/.eve/.workflow-data`. |
| `sandbox_data` | The sandbox daemon's images and session containers. |
| `sandbox_cache` | Files Eve shares with the daemon while it builds a template. Mounted at the same path in `web` and `sandbox`. |
| `sandbox_socket` | The daemon's Unix socket. |

To upgrade, update the checkout and run `docker compose up -d --build`. Migrations run when `web` starts. Per Eve's self-hosting guide, sessions on its local Workflow world do not resume after an upgrade that changes the Eve version.

## Limits

- **Not a production setup.** The agent is one process with its sessions in a local SQLite world, so there is one `web` container and no failover. The stack serves plain HTTP and includes no reverse proxy.
- **Team and member files are not mounted in the sandbox.** See [Sandbox](#sandbox).
- **Password sign-in only.** Email sign-in codes are checked by Vercel BotID, which answers 500 outside Vercel, and setting `RESEND_API_KEY` replaces password sign-in with them. The entrypoint refuses to start `web` with that variable set, so the stack sends no email. Invitations are shared as links.
- **One rate-limit bucket for all clients.** Better Auth limits password sign-in and sign-up to 10 requests a minute each. Outside Vercel no trusted header carries the client address, so all clients share those budgets.
- **No Docs PDF export.** The image has no Chrome or Chromium ([doc-pdf.ts](../apps/web/lib/api/doc-pdf.ts)).
- **Scheduled automations run only while the stack is up.** The agent process checks for due ones every minute.
- **No published image.** Compose builds the image from the checkout.
