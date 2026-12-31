#!/usr/bin/env bash
# One-command bootstrap of a server (task 14.1, docs/deploy/guide.md "Arranque rápido"). Oscar runs it on the server; nothing in the
# repository or in any task ever does.
#
#   bash scripts/deploy/bootstrap.sh --domain staging.example.com.au --env staging
#   bash scripts/deploy/bootstrap.sh --domain www.example.com.au --env production --i-understand-production
#   add --dry-run to print what would happen without running docker or writing any file.
#
# What it does: checks Docker, creates deploy/<env>.env from the example ONLY when it does not exist (mode 600, secrets from
# `openssl rand -base64 32`, never printed, never overwritten), starts the database, creates the database roles, builds and
# starts the stack, waits until it is healthy and prints the next steps. Safe to run again.
set -euo pipefail

ROOT="${BOOTSTRAP_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
WAIT_SECONDS="${BOOTSTRAP_WAIT_SECONDS:-420}"

say() { printf '%s\n' "$*"; }
die() { printf 'bootstrap: %s\n' "$*" >&2; exit 2; }

usage() {
  cat <<'USAGE'
Usage: bootstrap.sh --domain <host name> --env staging|production [--i-understand-production] [--dry-run]
  --domain  public host name that already points at this server (no https://, no port, no IP address).
            For a rehearsal without a domain: <ip-with-dashes>.sslip.io, for example 203-0-113-10.sslip.io.
  --env     staging (sandbox keys only; the payment setup assistant works) or production (no live mode exists yet).
  --dry-run print the steps; run no docker command and write no file.
USAGE
}

domain=""; env_name=""; understand=false; dry=false
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) [ $# -ge 2 ] || die "--domain needs a value"; domain="$2"; shift 2 ;;
    --domain=*) domain="${1#*=}"; shift ;;
    --env) [ $# -ge 2 ] || die "--env needs a value"; env_name="$2"; shift 2 ;;
    --env=*) env_name="${1#*=}"; shift ;;
    --i-understand-production) understand=true; shift ;;
    --dry-run) dry=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

[ -n "$domain" ] || { usage >&2; die "--domain is required"; }
case "$env_name" in
  staging|production) ;;
  "") usage >&2; die "--env is required (staging or production)" ;;
  *) die "--env must be staging or production, not '$env_name'" ;;
esac

# ---- Refusals: a domain Caddy can get a certificate for, and nothing that looks local or plain http ----
domain="${domain,,}"
case "$domain" in
  *://*|http:*|https:*) die "give the host name only (no http:// or https://): the site is always served over https" ;;
  */*|*:*|*" "*|*@*) die "'$domain' is not a host name: no path, port, space or user" ;;
esac
case "$domain" in
  localhost|*.localhost|*.local|*.internal|*.test|*.invalid|*.example) die "'$domain' looks local or is not a real name: Caddy cannot get a certificate for it" ;;
esac
if [[ "$domain" =~ ^[0-9.]+$ ]]; then
  die "'$domain' is an IP address: the site needs a host name over https. For a rehearsal use <ip-with-dashes>.sslip.io (for example 203-0-113-10.sslip.io)"
fi
[[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "'$domain' is not a valid host name"
if [ "$env_name" = production ] && [ "$understand" != true ]; then
  die "--env production needs --i-understand-production. Production has no live payment mode yet and the payment setup assistant creates no sandbox accounts there: to rehearse gateways use --env staging"
fi

envfile="$ROOT/deploy/$env_name.env"
example="$ROOT/deploy/$env_name.env.example"
if [ "$env_name" = production ]; then example="$ROOT/deploy/production.env.example"; fi
compose_files=(-f deploy/docker-compose.prod.yml)
if [ "$env_name" = staging ]; then compose_files+=(-f deploy/docker-compose.staging.yml); fi
[ -f "$example" ] || die "missing $example (run this from a full checkout of the repository)"
[ -f "$ROOT/deploy/docker-compose.prod.yml" ] || die "missing deploy/docker-compose.prod.yml"

SECRET_KEYS=(POSTGRES_ADMIN_PASSWORD MT_OWNER_PASSWORD MT_APP_PASSWORD EMAIL_HASH_KEY FILE_SIGNING_KEY AUTH_HMAC_KEY APP_ENCRYPTION_KEY)

# The value of KEY in the env file, read without executing the file (never printed by this script).
env_value() { sed -n "s/^$1=//p" "$envfile" | tail -n 1; }

# 43 URL-safe characters: usable inside a database URL (a plain base64 value could hold "/" or "+").
url_safe_secret() { openssl rand -base64 32 | tr -d '\n=' | tr '+/' '-_'; }

new_value() {
  case "$1" in
    APP_ENCRYPTION_KEY) openssl rand -base64 32 | tr -d '\n' ;;   # exactly base64 of 32 bytes
    SITE_ADDRESS) printf '%s' "$domain" ;;
    WEB_ORIGIN) printf 'https://%s' "$domain" ;;
    *) url_safe_secret ;;
  esac
}

create_env_file() {
  command -v openssl >/dev/null 2>&1 || die "openssl is needed to generate the secrets"
  umask 077
  local tmp="$envfile.tmp.$$" line key
  : > "$tmp"
  # Values live in shell variables and are written by builtins only: never in a command line or in the output.
  while IFS= read -r line || [ -n "$line" ]; do
    key="${line%%=*}"
    case "$line" in
      SITE_ADDRESS=*|WEB_ORIGIN=*|POSTGRES_ADMIN_PASSWORD=*|MT_OWNER_PASSWORD=*|MT_APP_PASSWORD=*|EMAIL_HASH_KEY=*|FILE_SIGNING_KEY=*|AUTH_HMAC_KEY=*|APP_ENCRYPTION_KEY=*)
        printf '%s=%s\n' "$key" "$(new_value "$key")" >> "$tmp" ;;
      *) printf '%s\n' "$line" >> "$tmp" ;;
    esac
  done < "$example"
  chmod 600 "$tmp"
  mv "$tmp" "$envfile"
}

check_existing_env_file() {
  local key
  [ "$(env_value SITE_ADDRESS)" = "$domain" ] || die "deploy/$env_name.env already exists with a different SITE_ADDRESS. It is never overwritten: use that domain, or move the file away yourself"
  [ "$(env_value WEB_ORIGIN)" = "https://$domain" ] || die "deploy/$env_name.env has a WEB_ORIGIN that is not https://$domain (never overwritten: fix it by hand)"
  for key in "${SECRET_KEYS[@]}"; do
    [ -n "$(env_value "$key")" ] || die "deploy/$env_name.env has an empty $key (never overwritten: fill it by hand)"
  done
  local enc; enc="$(env_value APP_ENCRYPTION_KEY)"
  [ "$(printf '%s' "$enc" | base64 -d 2>/dev/null | wc -c | tr -d ' ')" = 32 ] || die "APP_ENCRYPTION_KEY in deploy/$env_name.env is not base64 of exactly 32 bytes"
  [ "$(stat -c '%a' "$envfile" 2>/dev/null || stat -f '%Lp' "$envfile")" = 600 ] || chmod 600 "$envfile"
}

compose() { (cd "$ROOT" && docker compose --env-file "deploy/$env_name.env" "${compose_files[@]}" "$@"); }

wait_healthy() {
  local waited=0 out
  say "Waiting for db, api, web and caddy (up to ${WAIT_SECONDS}s)..."
  while [ "$waited" -lt "$WAIT_SECONDS" ]; do
    out="$(compose ps --format '{{.Service}}={{.State}}/{{.Health}}' 2>/dev/null || true)"
    if printf '%s\n' "$out" | grep -q '^db=running/healthy$' && printf '%s\n' "$out" | grep -q '^api=running/healthy$' \
      && printf '%s\n' "$out" | grep -q '^web=running/healthy$' && printf '%s\n' "$out" | grep -q '^caddy=running/'; then
      say "All services are healthy."; return 0
    fi
    sleep 5; waited=$((waited + 5))
  done
  say "Not healthy after ${WAIT_SECONDS}s. Look at: docker compose --env-file deploy/$env_name.env ${compose_files[*]} ps   and   ... logs api" >&2
  return 1
}

next_steps() {
  local prefix="docker compose --env-file deploy/$env_name.env ${compose_files[*]}"
  cat <<NEXT

Next steps
  1. SAVE A COPY OF deploy/$env_name.env OUTSIDE THE SERVER now, before anything depends on its keys, and check it: the output of
     sha256sum must be the same for both files (guide, "Arranque rápido", step 5). If APP_ENCRYPTION_KEY is lost, stored
     two-step secrets and gateway credentials cannot be read again. This script never printed them: read the file yourself.
  2. Only then, create the first owner (prints a one-time set-up link; open it in your browser):
       cd $ROOT && $prefix exec api pnpm api:cli staff:create --email <your email> --owner
  3. Open https://$domain/ and sign in at https://$domain/admin with that link. Check that http:// redirects to https://.
NEXT
  if [ "$env_name" = staging ]; then
    cat <<'NEXT'
  4. Staging has no live mode and no simulator: connect each gateway with its SANDBOX keys at /admin/gateways/connect.
     Webhook URLs the panel shows are public https addresses under /api/payments/webhooks/.
NEXT
  else
    cat <<'NEXT'
  4. Production has no live payment mode yet. Before opening to the public: set up backups and TEST A RESTORE (guide, "Copias").
NEXT
  fi
  say "  Docs: docs/deploy/guide.md"
}

# ---- Dry run ----
if [ "$dry" = true ]; then
  say "DRY RUN (no docker command is run and no file is written)"
  say "environment : $env_name"
  say "site address: $domain  (WEB_ORIGIN https://$domain)"
  say "env file    : deploy/$env_name.env"
  if [ -e "$envfile" ]; then say "  exists: it would be kept as it is (never overwritten) and checked for the same domain and non-empty secrets"
  else say "  missing: it would be created from $(basename "$example") with mode 600 and ${#SECRET_KEYS[@]} generated secrets (openssl rand -base64 32); no secret is printed"; fi
  say "steps:"
  say "  1. check docker, the compose plugin and openssl"
  say "  2. create or check deploy/$env_name.env"
  say "  3. docker compose ${compose_files[*]} up -d db, then wait for the database"
  say "  4. create the database roles (docs/deploy/guide.md step 7, deploy/db-init-prod.sql)"
  say "  5. docker compose ${compose_files[*]} up -d --build"
  say "  6. wait until db, api, web and caddy are healthy"
  say "  7. print the next steps (save deploy/$env_name.env outside the server, first owner, URL)"
  if [ "$env_name" = production ]; then say "note: production has no live payment mode yet and the payment setup assistant creates no sandbox accounts there"; fi
  exit 0
fi

# ---- Real run ----
command -v docker >/dev/null 2>&1 || die "docker is not installed (https://docs.docker.com/engine/install/ubuntu/)"
docker compose version >/dev/null 2>&1 || die "the docker compose plugin is missing (install docker-compose-plugin)"
docker info >/dev/null 2>&1 || die "cannot talk to the docker daemon: is it running, and are you in the docker group (or root)?"

if [ -e "$envfile" ]; then
  say "deploy/$env_name.env already exists: keeping it as it is."
  check_existing_env_file
else
  create_env_file
  say "Created deploy/$env_name.env (mode 600) with generated secrets. They are not shown here."
fi

say "Starting the database..."
compose up -d db
for _ in $(seq 1 60); do
  if compose exec -T db pg_isready -U postgres -d postgres >/dev/null 2>&1; then break; fi
  sleep 2
done
compose exec -T db pg_isready -U postgres -d postgres >/dev/null 2>&1 || die "the database did not become ready"

say "Creating the database roles (safe to repeat)..."
MT_OWNER_PASSWORD="$(env_value MT_OWNER_PASSWORD)" MT_APP_PASSWORD="$(env_value MT_APP_PASSWORD)" \
  compose exec -T -e MT_OWNER_PASSWORD -e MT_APP_PASSWORD db psql -q -U postgres -v ON_ERROR_STOP=1 -d postgres -f /db-init-prod.sql >/dev/null

say "Building and starting everything (the first build takes several minutes)..."
compose up -d --build || die "the stack did not start. If the migrate step failed, read: docker compose --env-file deploy/$env_name.env ${compose_files[*]} logs migrate (docs/deploy/guide.md, \"Si falla la migración\")"
wait_healthy
next_steps
