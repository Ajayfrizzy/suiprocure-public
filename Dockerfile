# Candidate for a single HTTPS ingress with a private loopback API.
# Verify the resolved base-image digest during local acceptance.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare pnpm@10.20.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile
COPY apps/api apps/api
COPY apps/web apps/web
COPY packages/contracts packages/contracts
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm db:generate && pnpm --filter @suiprocure/contracts build \
    && pnpm --filter @suiprocure/api build && pnpm --filter @suiprocure/web build \
    && test -f apps/web/.next/standalone/apps/web/server.js \
    && mkdir -p apps/web/.next/standalone/apps/web/.next \
    && cp -R apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
# Preserve pnpm workspace symlinks and generated Prisma engine; optimize only after runtime acceptance.
COPY --from=build --chown=node:node /app /app
COPY --chown=node:node deployment/start.mjs deployment/start.mjs
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
USER node
EXPOSE 3000
CMD ["node", "deployment/start.mjs"]
