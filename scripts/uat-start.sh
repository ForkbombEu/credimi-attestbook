#!/usr/bin/env bash
# Starts the UAT server with the test-only administrator configuration created
# by `bun scripts/uat-setup.ts` (issue #88). Keeping the values in an ignored
# file under dist/ keeps them out of committed sources and out of the shell
# history of the sandbox.

set -euo pipefail

environment_file="dist/uat/admin.env"
if [[ ! -f "$environment_file" ]]; then
  echo "missing $environment_file; run mise run uat:setup first" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$environment_file"
set +a

# Test-only: a local UAT scenario may point a webhook callback at a disposable
# loopback HTTP server so it can observe the verification handshake. This is
# the explicitly configured test-loopback opt-in; a DNS name still may never
# resolve to a non-public address and production keeps the flag off.
export SUBSCRIPTIONS_ALLOW_LOOPBACK_HTTP=1

# Start the disposable Publisher fixture used by the Trusted List and LoTE
# suggestion UAT (#165). It serves only loopback metadata for disposable test
# data, and `POST /__control/offline` on the same port makes the catalog
# unreachable so a scenario can observe the local fallback.
publisher_port="${UAT_PUBLISHER_PORT:-3011}"
export UAT_PUBLISHER_PORT="$publisher_port"
UAT_PUBLISHER_PORT="$publisher_port" bun scripts/uat-publisher-fixture.ts \
  >"dist/uat/publisher-fixture.log" 2>&1 &
publisher_pid=$!
for _ in $(seq 1 100); do
  if curl --silent --fail "http://127.0.0.1:${publisher_port}/__control/status" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done
if ! curl --silent --fail "http://127.0.0.1:${publisher_port}/__control/status" >/dev/null 2>&1; then
  echo "the disposable Publisher fixture did not start on port ${publisher_port}" >&2
  cat "dist/uat/publisher-fixture.log" >&2 || true
  exit 1
fi
# Test-only: the suggestion client may contact this literal loopback origin
# over plain http. Production never sets either variable.
export TRUST_LIST_PUBLISHER_ORIGIN="http://127.0.0.1:${publisher_port}"
export TRUST_LIST_PUBLISHER_ALLOW_LOOPBACK_HTTP=1

# Run the application under the test-only supervisor so a local UAT can restart
# it through `POST http://127.0.0.1:3001/restart` and observe restart
# persistence. The supervisor forwards the application's output and keeps the
# application on its normal port; it binds loopback only and is never used by
# the production image.
exec bun scripts/uat-supervisor.ts
