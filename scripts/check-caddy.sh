#!/usr/bin/env bash
# Task 24.1: runs both Caddyfiles with the Caddy image of production (the tag is read from the compose file). Needs Docker.
#   check-caddy.sh                   validates them
#   check-caddy.sh --live <network>  serves the stack of that Docker network (web:3000, api:4000) through each one, sends
#                                    requests full of made-up personal values, and reads what Caddy logged
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
image=$(sed -nE 's/^ {4}image: (caddy:[A-Za-z0-9._-]+(@sha256:[0-9a-f]{64})?)$/\1/p' deploy/docker-compose.prod.yml)
[ -n "$image" ] || { echo "no caddy image in deploy/docker-compose.prod.yml" >&2; exit 1; }
mode="${1:-}"; network="${2:-}"
name=mt-caddy-check
fail() { echo "check-caddy: $1" >&2; exit 1; }

site=http://localhost:18080
email=jane.citizen@example.com
session=cs_0123456789abcdef0123456789abcdef
token=aB3_-aB3_-aB3_-aB3_-aB3_-aB3_-aB3_-aB3_-xyz
booking=MT-ABC123
id=0c0d3f4e-6a51-4c4b-9d0f-24f1a2b3c4d5

# What is asserted about the logs, apart from Docker: check-caddy.test.mjs sources this file and calls these.
clean() { # <what> <log>
  local value
  for value in jane citizen example.com "$session" "$token" "$booking" "$id" aB3_ rewrit Referer; do
    if grep -iF -- "$value" <<<"$2" >&2; then fail "$1 holds \"$value\""; fi
  done
}
# Prints what matters of the logs in $own and $log: every line about the broken requests, and how each one ended.
show_broken() {
  echo "-- Caddy's own log, broken requests:"; grep -E '"logger":"http\.(log\.error|stdlib|handlers)' <<<"$own" | tail -20 || true
  echo "-- access log, answers by method and status:"; ends
}
ends() { sed -nE 's/.*"method":"([A-Z]+)".*"uri":"\/(account|races)".*"status":([0-9]+).*/\1 \3/p' <<<"$log" | sort | uniq -c | tr '\n' ';'; echo; }
check_control() { # reads $own and $visitor: without the rules the address comes out
  local field
  for field in msg error; do
    grep -qE "\"$field\":\"[^\"]*$visitor" <<<"$own" || { show_broken >&2; fail "the broken connections do not bring the address out in \"$field\": this check proves nothing"; }
  done
}
check_broken() { # <Caddyfile>; reads $own, $log and $visitor
  local file="$1"
  if grep -F -- "$visitor" <<<"$own"$'\n'"$log" >&2; then fail "$file: a log holds the visitor's address"; fi
  grep -qE '"error":"[^"]*\[address\]' <<<"$own" || { show_broken >&2; fail "$file: no error text with its address removed"; }
  # No pipe into grep -q: with pipefail, a reader that stops at its first match kills the writer of the pipe on a large log,
  # and the pipeline fails although the line is there. Both conditions are on one line of the log, in either order.
  grep -qE '"logger":"http\.log\.error.*"status":50[0-9]|"status":50[0-9].*"logger":"http\.log\.error' <<<"$own" || { show_broken >&2; fail "$file: the broken request is not in Caddy's own log"; }
  if grep -E '"logger":"http\.(log\.error|stdlib)' <<<"$own" | grep '"msg"' >&2; then fail "$file: a failure is written with its message"; fi
}
# Sourced (by the test): the definitions only, nothing is run.
if [ "${BASH_SOURCE[0]}" != "$0" ]; then return 0; fi

if [ "$mode" != --live ]; then
  for file in Caddyfile Caddyfile.staging; do
    echo "== $file ($image)"
    docker run --rm -e SITE_ADDRESS=example.com -v "$PWD/deploy/$file:/etc/caddy/Caddyfile:ro" "$image" caddy validate --config /etc/caddy/Caddyfile
  done
  exit 0
fi

[ -n "$network" ] || fail "--live needs a Docker network"
upstream=mt-caddy-upstream; broken=mt-caddy-broken; breaker=mt-caddy-breaker; control=$(mktemp)
# Any image with node: the one the running stack was built with.
node_image=marathon-trips-web
chmod 644 "$control"
trap 'docker rm -f "$name" "$upstream" "$breaker" >/dev/null 2>&1 || true; docker network rm "$broken" >/dev/null 2>&1 || true; rm -f "$control"' EXIT

start() { # <path of the Caddyfile> <docker network>
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --network "$2" -p 18080:8080 -e SITE_ADDRESS=:8080 -v "$1:/etc/caddy/Caddyfile:ro" "$image" >/dev/null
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

read_logs() {
  own=$(docker logs "$name" 2>&1)
  log=$(docker exec "$name" cat /data/logs/access.log)
}
# Breaks connections half-way from $breaker, whose address is $visitor, until both kinds are in Caddy's own log: a line that
# matches <posts> and one that matches <gets>. Which error Caddy sees first is a race of Go's HTTP server: a reset gives the
# reader of the body a network error and cancels the request at the same time. If the cancellation wins, Caddy calls it
# 499 and writes nothing in its own log; if the network error wins, it is a 502 with the error's text. So the connections
# are broken again, many at once, and not only waited for.
break_off() { # <path of the Caddyfile> <posts> <gets>
  start "$1" "$broken"
  local round poll lines before
  for round in $(seq 1 15); do
    docker exec "$breaker" node /reset.cjs client "$name" 20 5 || fail "round $round: a connection was not broken half-way"
    for poll in $(seq 1 10); do
      read_logs
      if grep -qE "$2" <<<"$own" && grep -qE "$3" <<<"$own"; then
        # Both are there; now until no line has come for a second, so that the checks read all of them.
        lines=-1
        for poll in $(seq 1 20); do
          before=$lines; lines=$(wc -l <<<"$own$log"); [ "$lines" = "$before" ] && break
          sleep 1; read_logs
        done
        echo "broken connections, round $round: $(ends)"
        return 0
      fi
      sleep 0.5
    done
  done
  show_broken >&2
  fail "$1: after $round rounds of broken connections, Caddy's own log has not both kinds"
}
docker network create "$broken" >/dev/null
docker run -d --name "$upstream" --network "$broken" --network-alias web --network-alias api --entrypoint node \
  -v "$PWD/scripts/check-caddy-reset.cjs:/reset.cjs:ro" "$node_image" /reset.cjs server >/dev/null
docker run -d --name "$breaker" --network "$broken" --entrypoint node -v "$PWD/scripts/check-caddy-reset.cjs:/reset.cjs:ro" "$node_image" /reset.cjs idle >/dev/null
visitor=$(docker exec "$breaker" node /reset.cjs address)
[[ "$visitor" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || fail "the client gave no address"
# First without the rules, to know that these requests do bring the address out, in the message and in the error field.
sed -E '/message_key ""/d; /^\t+error(Verbose)? regexp /d' deploy/Caddyfile > "$control"
break_off "$control" "\"msg\":\"[^\"]*$visitor.*\"method\":\"POST\"" "\"method\":\"GET\".*\"error\":\"[^\"]*$visitor"
check_control
for file in Caddyfile Caddyfile.staging; do
  break_off "$PWD/deploy/$file" '"logger":"http\.log\.error.*("method":"POST".*"status":50[0-9]|"status":50[0-9].*"method":"POST")' '"method":"GET".*"error":"[^"]*\[address\]'
  check_broken "$file"
  echo "== $file, broken connections: ok"
done

for file in Caddyfile Caddyfile.staging; do
  start "$PWD/deploy/$file" "$network"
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
  start "$PWD/deploy/$file" bridge
  visit "$file"
  own=$(docker logs "$name" 2>&1)
  grep -qF '"uri":"/races[removed]"' <<<"$own" || { echo "$own" >&2; fail "$file: a failed request is not in Caddy's own log"; }
  clean "$file: Caddy's own log" "$own"
  echo "== $file: ok"
done
