# One image for the API and the web app in development (docker compose). Not a production image:
# deployment is out of scope until Oscar chooses hosting (docs/research/hosting.md).
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate \
 && apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
# APP_ENV and DATABASE_URL are not needed to build; prisma generate only reads the schema.
RUN pnpm --filter @mt/shared build && pnpm --filter @mt/api exec prisma generate
# WEB_ORIGIN is public (not a secret). Static pages bake canonical, Open Graph, hreflang and JSON-LD addresses at build
# time, so the production build must receive it (build.args in deploy/docker-compose.prod.yml).
ARG WEB_ORIGIN
# The languages served are switched in the panel and read at run time (task 12.1); the image never pins them.
RUN pnpm --filter @mt/api exec tsc -p tsconfig.build.json && pnpm --filter @mt/web build

FROM base AS api
CMD ["bash", "scripts/api-entrypoint.sh"]

FROM base AS web
ARG WEB_ORIGIN
ENV WEB_ORIGIN=${WEB_ORIGIN}
CMD ["pnpm", "--filter", "@mt/web", "start"]
