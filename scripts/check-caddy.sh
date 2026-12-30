#!/usr/bin/env bash
# Task 24.1: runs both Caddyfiles with the Caddy image of production (the tag is read from the compose file). Needs Docker.
#   check-caddy.sh                   validates them
#   check-caddy.sh --live <network>  serves the stack of that Docker network (web:3000, api:4000) through each one, sends
#                                    requests full of made-up personal values, and reads what Caddy logged
set -euo pipefail
cd "$(dirname "$0")/.."
image=$(sed -nE 's/^ {4}image: (caddy:[A-Za-z0-9._-]+)$/\1/p' deploy/docker-compose.prod.yml)
[ -n "$image" ] || { echo "no caddy image in deploy/docker-compose.prod.yml" >&2; exit 1; }
mode="${1:-}"; network="${2:-}"
name=mt-caddy-check
fail() { echo "check-caddy: $1" >&2; exit 1; }

if [ "$mode" != --live ]; then
  for file in Caddyfile Caddyfile.staging; do
    echo "== $file ($image)"
    docker run --rm -e SITE_ADDRESS=example.com -v "$PWD/deploy/$file:/etc/caddy/Caddyfile:ro" "$image" caddy validate --config /etc/caddy/Caddyfile
  done
  exit 0
fi

[ -n "$network" ] || fail "--live needs a Docker network"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
site=http://localhost:18080
email=jane.citizen@example.com
session=cs_0123456789abcdef0123456789abcdef
token=aB3_-aB3_-aB3_-aB3_-aB3_-aB3_-aB3_-aB3_-xyz
booking=MT-ABC123
id=0c0d3f4e-6a51-4c4b-9d0f-24f1a2b3c4d5

start() { # <file> <docker network>
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --network "$2" -p 18080:8080 -e SITE_ADDRESS=:8080 -v "$PWD/deploy/$1:/etc/caddy/Caddyfile:ro" "$image" >/dev/null
  for _ in $(seq 1 30); do curl -s -o /dev/null "$site/" && return 0; sleep 1; done
  docker logs "$name" >&2
  fail "$1: Caddy did not start"
}
ask() { # <path> [curl options]: every place a visitor can put a value
  local path="$1"; shift
  curl -s -o /dev/null -D /tmp/check-caddy.headers -A "agent $email" -H "Cookie: s=$token" -H "Authorization: Bearer $token" -H "Referer: $site/?email=$email" \
    -H "X-Request-Id: $id" -H "X-Anything: $email" "$@" "$site$path"
}
visit() {
  ask "/races?email=$email&token=$token"
  grep -qi '^x-middleware-rewrite:' /tmp/check-caddy.headers && fail "$1: the visitor gets X-Middleware-Rewrite"
  ask "/races?email=$email&token=$token" -H 'RSC: 1'
  ask "/payments/return?ref=$booking&token=$token&PayerID=$email"
  ask "/pay/card/$session"
  ask "/api/payments/card-sessions/$session/authenticated" -X POST
  ask "/api/payments/webhooks/$token" -X POST
  ask "/api/unsubscribe/$id.$token" -X POST
  ask "/api/account/bookings/$booking?email=$email"
  ask "/$email"
}
clean() { # <what> <log>
  local value
  for value in jane citizen example.com "$session" "$token" "$booking" "$id" aB3_ rewrit Referer; do
    if grep -iF -- "$value" <<<"$2" >&2; then fail "$1 holds \"$value\""; fi
  done
}

for file in Caddyfile Caddyfile.staging; do
  start "$file" "$network"
  visit "$file"
  log=$(docker exec "$name" cat /data/logs/access.log)
  clean "$file: the access log" "$log"
  for want in '"uri":"/races[removed]"' '"uri":"/payments/return[removed]"' '"uri":"/pay/card/[removed]"' '"uri":"/api/payments/webhooks/[removed]"' '"uri":"/api/payments/card-sessions/[removed]/authenticated"' '"content_type":"text/html'; do
    grep -qF -- "$want" <<<"$log" || { echo "$log" >&2; fail "$file: the access log has no $want"; }
  done
  grep -qE '"remote_ip":"[0-9]+\.[0-9]+\.[0-9]+\.0"' <<<"$log" || fail "$file: the visitor's address is not cut"
  # The reference in the answer is the one in the log.
  ask /api/auth/customer/session
  reference=$(sed -nE 's/^x-request-id: ([0-9a-f-]{36}).*/\1/Ip' /tmp/check-caddy.headers)
  [ -n "$reference" ] || fail "$file: the answer has no reference"
  docker exec "$name" grep -qF "\"request_id\":\"$reference\"" /data/logs/access.log || fail "$file: the reference is not in the access log"

  # Without the web app behind it, every request fails and is written to Caddy's own log.
  start "$file" bridge
  visit "$file"
  own=$(docker logs "$name" 2>&1)
  grep -qF '"uri":"/races[removed]"' <<<"$own" || { echo "$own" >&2; fail "$file: a failed request is not in Caddy's own log"; }
  clean "$file: Caddy's own log" "$own"
  echo "== $file: ok"
done
