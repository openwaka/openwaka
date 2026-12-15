# syntax=docker/dockerfile:1

# The OpenWaka web app and Eve agent in one image, for docker/docker-compose.yaml. See docs/deploy/docker.md.
#
# The image holds the source, its dependencies and the Next.js build. The Eve agent is built when the container
# starts (docker/entrypoint.mjs), because Eve prepares its sandbox template on the Docker daemon the agent will
# use, and no daemon is reachable during `docker build`.

# Override the base images to pull through a mirror or a private registry.
ARG NODE_IMAGE=node:26-bookworm-slim
ARG DOCKER_CLI_IMAGE=docker:29-cli

FROM ${DOCKER_CLI_IMAGE} AS docker-cli

FROM ${NODE_IMAGE} AS app

# Eve's Docker sandbox provider drives the docker CLI against the sandbox daemon (DOCKER_HOST).
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

ENV NEXT_TELEMETRY_DISABLED=1 \
    EVE_TELEMETRY_DISABLED=1

WORKDIR /app
RUN chown node:node /app

# The pnpm version comes from package.json's packageManager field.
COPY package.json ./
RUN npm install --global "pnpm@$(node -p 'require("./package.json").packageManager.split("@")[1]')" \
  && npm cache clean --force

USER node

COPY --chown=node:node . .

# The pnpm store and metadata cache stay in build caches, outside the image.
RUN --mount=type=cache,id=openwaka-pnpm-store,target=/home/node/.pnpm-store,uid=1000,gid=1000 \
    --mount=type=cache,id=openwaka-pnpm-cache,target=/home/node/.cache/pnpm,uid=1000,gid=1000 \
  pnpm install --frozen-lockfile --store-dir /home/node/.pnpm-store

# Prerendered pages read the app's public origin (BETTER_AUTH_URL, docs/deploy/env.md) at build time, so it has to be
# the origin the container runs at: Compose passes the same value to both. Empty means http://localhost:3000. The two
# .eve directories are volume mount points; creating them here gives a new named volume the app user's ownership.
ARG WAKA_APP_ORIGIN=
RUN BETTER_AUTH_URL="${WAKA_APP_ORIGIN}" pnpm --filter @waka/web build \
  && rm -rf apps/web/.next/cache \
  && mkdir -p apps/web/.eve/.workflow-data apps/web/.eve/sandbox-cache

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000

# Run with an init process (`init: true` in Compose, `docker run --init`): the agent leaves child processes to reap.
ENTRYPOINT ["node", "/app/docker/entrypoint.mjs"]
CMD ["web"]
