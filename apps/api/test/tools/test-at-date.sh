#!/usr/bin/env bash
# Task 23.3, test tool only: runs a command as if today were another day, with its own throwaway PostgreSQL, so the real
# code (including now() and the triggers) sees that date. Linux, run as root, needs gcc and PostgreSQL 16 server binaries.
# Usage, from apps/api:  test/tools/test-at-date.sh 2027-07-01 -- npx vitest run --config vitest.config.mts test/modules/bookings
# The day starts at 10:00 Brisbane time, or at the time given (2027-12-31T23:50) and the clock runs on from there.
# "real" instead of a date runs today, on the same throwaway server.
set -euo pipefail
day="$1"; shift; [ "${1:-}" = -- ] && shift
repo=$(cd "$(dirname "$0")/../../../.." && pwd)
bin=${PG_BIN:-/usr/lib/postgresql/16/bin}
dir=${TEST_AT_DATE_DIR:-/tmp/test-at-date}; port=${TEST_AT_DATE_PORT:-5499}; db=mt_at_date
mkdir -p "$dir"; chmod 755 "$dir"
gcc -shared -fPIC -O2 -o "$dir/clock-shift.so" "$repo/apps/api/test/tools/clock-shift.c" -ldl
[ -f "$dir/data/PG_VERSION" ] || { mkdir -p "$dir/data"; chown postgres "$dir" "$dir/data"; su postgres -c "$bin/initdb -D $dir/data -U postgres --auth=trust" >/dev/null; }
chown postgres "$dir"
su postgres -c "$bin/pg_ctl -D $dir/data stop -m fast" >/dev/null 2>&1 || true
shift_env=()
if [ "$day" != real ]; then
  at="$day 10:00:00"; [[ "$day" == *T* ]] && at="${day/T/ }:00"   # Brisbane time
  seconds=$(( $(date -d "$at +1000" +%s) - $(date +%s) ))
  shift_env=(LD_PRELOAD="$dir/clock-shift.so" CLOCK_SHIFT_SECONDS="$seconds")
fi
su postgres -c "env ${shift_env[*]:-} $bin/pg_ctl -D $dir/data -o '-p $port -k $dir -c fsync=off -c timezone=UTC' -l $dir/log -w start" >/dev/null
trap 'su postgres -c "$bin/pg_ctl -D $dir/data stop -m fast" >/dev/null 2>&1 || true' EXIT
q() { psql -q -v ON_ERROR_STOP=1 "$@" >/dev/null; }
q -h localhost -p "$port" -U postgres -d postgres -c "DROP DATABASE IF EXISTS $db"
sed "s/marathon_trips/$db/g" "$repo/docker/db/init/01-roles.sql" > "$dir/roles.sql"
q -h localhost -p "$port" -U postgres -d postgres -f "$dir/roles.sql"
url() { grep "^$1=" "$repo/.env.example" | cut -d= -f2- | sed "s/marathon_trips/$db/; s/:5432/:$port/"; }
for m in $(ls "$repo/apps/api/prisma/migrations" | grep -E '^[0-9]{4}_' | sort); do
  q "$(url MIGRATION_DATABASE_URL)" -f "$repo/apps/api/prisma/migrations/$m/migration.sql"
done
set -a; . "$repo/.env.example"; set +a
export APP_ENV=test DATABASE_URL="$(url DATABASE_URL)" MIGRATION_DATABASE_URL="$(url MIGRATION_DATABASE_URL)" PGPORT="$port" PGHOST=localhost PGUSER=postgres PGPASSWORD=postgres
env ${shift_env[@]+"${shift_env[@]}"} "$@"
