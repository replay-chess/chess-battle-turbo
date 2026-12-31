#!/usr/bin/env bash
# The `verify` job of .github/workflows/ci.yml, run on this machine before a push to `dev` (CLAUDE.md: dev has no
# CI on GitHub; the checks run here). Same steps, same order, same Node major as CI, a throwaway Postgres in Docker
# for the Prisma drift gate. Every step runs even when an earlier one fails; the summary lists what failed and the
# exit code is the number of failed steps.
#
#   scripts/ci/local-verify.sh            every step
#   scripts/ci/local-verify.sh --no-build skip the web build and the four checks that read its output
#   scripts/ci/local-verify.sh --only unit,lint-delta   named steps only (names are printed in the summary)
#
# Logs: $CI_LOCAL_LOG_DIR (default: a new directory under $TMPDIR), one file per step.
set -uo pipefail
cd "$(dirname "$0")/../.."

NODE_MAJOR=$(sed -n 's/^  NODE_VERSION: *\([0-9]*\).*/\1/p' .github/workflows/ci.yml | head -n1)
NO_BUILD=0
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) NO_BUILD=1 ;;
    --only) ONLY=",$2,"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
  shift
done

# CI's Node major. A different local Node hides failures (2026-12-31: a test passed on Node 26 and failed on 22).
if [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  NODE_BIN=$(npx -y -p "node@$NODE_MAJOR" which node) || { echo "cannot get Node $NODE_MAJOR" >&2; exit 69; }
  PATH="$(dirname "$NODE_BIN"):$PATH"
  export PATH
fi
echo "node $(node -v), pnpm $(pnpm -v)"

LOG_DIR=${CI_LOCAL_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/ci-local.XXXXXX")}
mkdir -p "$LOG_DIR"
echo "logs: $LOG_DIR"

# The drift gate's shadow database, and the URL Prisma reads for `generate` and the build. Never a remote database.
SHADOW_PORT=${CI_LOCAL_SHADOW_PORT:-55432}
SHADOW_NAME=rc-ci-local-shadow
docker rm -f "$SHADOW_NAME" >/dev/null 2>&1
docker run -d --rm --name "$SHADOW_NAME" -e POSTGRES_PASSWORD=shadow -p "127.0.0.1:$SHADOW_PORT:5432" postgres:17 >/dev/null \
  || { echo "cannot start the shadow Postgres (is Docker running?)" >&2; exit 69; }
trap 'docker rm -f "$SHADOW_NAME" >/dev/null 2>&1' EXIT
for _ in $(seq 1 30); do docker exec "$SHADOW_NAME" pg_isready -q 2>/dev/null && break; sleep 1; done
export DATABASE_URL="postgresql://postgres:shadow@localhost:$SHADOW_PORT/postgres"
export DIRECT_URL="$DATABASE_URL"
unset TEST_DATABASE_URL
export NEXT_TELEMETRY_DISABLED=1 NEXT_WEBPACK_CACHE=off NODE_OPTIONS=--max-old-space-size=8192

FAILED=()
PASSED=()
SKIPPED=()
step() { # step <name> <command…>
  local name=$1; shift
  if [ -n "$ONLY" ] && [[ "$ONLY" != *",$name,"* ]]; then SKIPPED+=("$name"); return; fi
  printf '%-14s ' "$name"
  local start=$SECONDS
  # Not inside `if`: bash ignores `set -e` in a condition, and a step with several commands would report only its last.
  ( set -eo pipefail; "$@" ) >"$LOG_DIR/$name.log" 2>&1
  local rc=$?
  if [ "$rc" = 0 ]; then
    PASSED+=("$name"); echo "ok    $((SECONDS - start))s"
  else
    FAILED+=("$name"); echo "FAIL  $((SECONDS - start))s  ($LOG_DIR/$name.log)"
  fi
}

install() { pnpm install --frozen-lockfile; }
gitleaks_scan() {
  docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.30.1 git /repo --log-opts=--all --redact --no-banner \
    --config /repo/.gitleaks.toml --baseline-path /repo/.gitleaks-baseline.json
}
generate() { pnpm --filter @repo/db generate; }
types() {
  for p in web web-socket @repo/contracts @repo/analytics @repo/db @repo/game-core @repo/chess-fixtures \
    @repo/chess-analysis @repo/chess-import @repo/chess-training analysis-worker @repo/domain; do
    pnpm --filter "$p" check-types
  done
}
orphans() { node scripts/qa/check-test-globs.mjs; }
engine() { node apps/web/scripts/build-engine-assets.mjs && git diff --exit-code -- apps/web/features/engine/manifest.ts; }
unit() {
  # As on CI, where the unit tests see a clean checkout: no gitignored apps/web/.env.test (the Playwright configs
  # load it over the environment, and the remote-database guard then refuses to import them) and no earlier build
  # (a test reads the last build's sw.js when one is present).
  local empty_env="$LOG_DIR/empty.env"
  : >"$empty_env"
  E2E_ENV_FILE="$empty_env" NEXT_DIST_DIR=.next-none pnpm --filter web test:unit
  for p in @repo/contracts @repo/analytics @repo/db @repo/game-core @repo/chess-fixtures web-socket \
    @repo/chess-analysis @repo/chess-import @repo/chess-training analysis-worker @repo/domain; do
    pnpm --filter "$p" test
  done
}
ops() { pnpm test:ops; }
env_manifest() { pnpm --filter web exec tsx scripts/launch/check-env.ts --scan scripts/ops --scan scripts/db; }
lint_packages() {
  for p in @repo/chess-analysis @repo/chess-import @repo/chess-training analysis-worker @repo/domain; do
    pnpm --filter "$p" lint
  done
}
licence() { pnpm --filter @repo/chess-analysis license-check; }
lint_delta() { node apps/web/scripts/lint-delta.mjs --all; }
drift() { pnpm tsx scripts/db/check-drift.ts --shadow-database-url "$DATABASE_URL"; }
openapi() { pnpm --filter @repo/contracts openapi && git diff --exit-code docs/api/openapi.json; }
build() {
  NEXT_PUBLIC_APP_ENV=test ALLOW_TEST_HOOKS=1 ROUTE_VALIDATE_RESPONSES=1 NEXT_PUBLIC_POSTHOG_KEY="" \
    NEXT_PUBLIC_SENTRY_DSN="" SENTRY_DSN="" NEXT_PUBLIC_GA_MEASUREMENT_ID="" \
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_Y2xlcmsuZXhhbXBsZS5jb20k CLERK_SECRET_KEY=sk_test_ci_dummy_not_a_real_key \
    NEXT_PUBLIC_WEBSOCKET_URL=ws://localhost:3002 POLAR_SERVER=sandbox POLAR_ACCESS_TOKEN=ci-dummy-token \
    NEXT_PUBLIC_PUBLIC_V3=on NEXT_PUBLIC_CONSENT_BAR=on NEXT_PUBLIC_PWA_V3=on \
    pnpm --filter web build
}
sw_routes() { node apps/web/scripts/check-sw-routes.mjs; }
sw_precache() { node apps/web/scripts/check-sw-precache.mjs; }
bundle() { node apps/web/scripts/check-bundle-budgets.mjs --json "$LOG_DIR/bundle-report.json"; }
caddy() { deploy/oci/check-caddy-routes.sh; }

step install install
step gitleaks gitleaks_scan
step generate generate
step types types
step orphans orphans
step engine engine
step unit unit
step ops ops
step env-manifest env_manifest
step lint-packages lint_packages
step licence licence
step lint-delta lint_delta
step drift drift
step openapi openapi
if [ "$NO_BUILD" = 1 ]; then
  SKIPPED+=(build sw-routes sw-precache bundle)
else
  step build build
  step sw-routes sw_routes
  step sw-precache sw_precache
  step bundle bundle
fi
step caddy caddy

echo
echo "passed:  ${PASSED[*]:-none}"
echo "skipped: ${SKIPPED[*]:-none}"
echo "failed:  ${FAILED[*]:-none}"
exit "${#FAILED[@]}"
