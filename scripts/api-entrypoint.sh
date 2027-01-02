#!/usr/bin/env bash
# Container start for the API: check the schema, seed demo data (never in production), then serve as mt_app. Migrations are
# the "migrate" service's job (task 24.3); this container has no owner credentials.
set -euo pipefail
cd /app/apps/api
node dist/platform/database/check-schema.js
if [ "${APP_ENV:-}" != "production" ]; then pnpm exec tsx prisma/seed/seed.ts; fi
exec node dist/main.js
