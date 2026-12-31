#!/usr/bin/env bash
# The `integration` job of .github/workflows/ci.yml, run on this machine before a push to `dev` (CLAUDE.md: dev has no
# CI on GitHub; the checks run here). Same steps, same order, same Node major as CI, against a throwaway Postgres 17 in
# Docker that this script starts and removes. A failed install, generate or migrate-seed stops the run (nothing after
# it can mean anything); every other step runs even when an earlier one fails. The summary lists what failed and the
# exit code is the number of failed steps.
#
#   scripts/ci/local-integration.sh                       every step
#   scripts/ci/local-integration.sh --only int-web,ops-int   named steps only (names are printed in the summary);
#                                                         `test-int` names every int-<package> step
#   scripts/ci/local-integration.sh --keep-db             leave the database running at the end, and reuse it when it
#                                                         is already running: `--keep-db --only <steps>` reruns steps
#                                                         on the database an earlier `--keep-db` run prepared
#
# Different from CI, on purpose:
#   - `pnpm -r --workspace-concurrency=1 test:int` stops at the first failing package; here each package is its own
#     step (int-<package>, pnpm's order), so one red package does not hide the others. Counts are in the summary.
#   - No PostgreSQL client on this machine (or not version 17): psql / pg_dump / pg_restore are the container's, through
#     `docker exec` (LAUNCH_PSQL, the repo's convention). That also un-skips the suites CI skips for want of LAUNCH_PSQL.
#   - The EXPLAIN reports go to the log directory, not perf/results/. The failure diagnostics step is not run.
#
# Env: CI_LOCAL_INT_NAME (container, default rc-ci-local-int), CI_LOCAL_INT_PORT (default 55433), CI_LOCAL_LOG_DIR
# (default: a new directory under $TMPDIR; one log file per step). Whatever DATABASE_URL / DIRECT_URL /
# TEST_DATABASE_URL the caller has are replaced: nothing here can reach a remote database.
set -uo pipefail
cd "$(dirname "$0")/../.."

NODE_MAJOR=$(sed -n 's/^  NODE_VERSION: *\([0-9]*\).*/\1/p' .github/workflows/ci.yml | head -n1)
KEEP_DB=0
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --keep-db) KEEP_DB=1 ;;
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

LOG_DIR=${CI_LOCAL_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/ci-local-int.XXXXXX")}
mkdir -p "$LOG_DIR"
echo "logs: $LOG_DIR"

# The job's `db` service: postgres:17-alpine, database `replay`, loopback only.
DB_NAME=${CI_LOCAL_INT_NAME:-rc-ci-local-int}
DB_PORT=${CI_LOCAL_INT_PORT:-55433}
PW_FILE=/var/lib/postgresql/ci-local-roles.env # inside the container: the generated role passwords, for --keep-db reruns
db_ready() { docker exec -e PGPASSWORD=postgres "$DB_NAME" psql -h 127.0.0.1 -U postgres -d replay -qtc 'select 1' >/dev/null 2>&1; }
wait_db() { for _ in $(seq 1 60); do db_ready && return 0; sleep 1; done; return 1; }
if [ "$KEEP_DB" = 1 ] && db_ready; then
  echo "database: reusing $DB_NAME (127.0.0.1:$DB_PORT)"
else
  docker rm -f -v "$DB_NAME" >/dev/null 2>&1
  docker run -d --name "$DB_NAME" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=replay \
    -p "127.0.0.1:$DB_PORT:5432" postgres:17-alpine >/dev/null \
    || { echo "cannot start the Postgres container (is Docker running? is port $DB_PORT free?)" >&2; exit 69; }
  echo "database: started $DB_NAME (127.0.0.1:$DB_PORT)"
fi
if [ "$KEEP_DB" = 1 ]; then
  trap 'echo "database kept: $DB_NAME (remove with: docker rm -f -v $DB_NAME)"' EXIT
else
  trap 'docker rm -f -v "$DB_NAME" >/dev/null 2>&1' EXIT
fi
wait_db || { echo "the Postgres container did not become ready" >&2; exit 69; }

export DATABASE_URL="postgresql://postgres:postgres@localhost:$DB_PORT/replay"
export DIRECT_URL="$DATABASE_URL"
export TEST_DATABASE_URL="$DATABASE_URL"
export E2E_LOG_DIR="$LOG_DIR/ci-logs"
export NEXT_TELEMETRY_DISABLED=1 NEXT_WEBPACK_CACHE=off NODE_OPTIONS=--max-old-space-size=8192

# The role passwords CI generates in its role steps (and exports through $GITHUB_ENV). Generated once per database.
if ! docker exec "$DB_NAME" test -s "$PW_FILE" 2>/dev/null; then
  printf 'RT_PW=%s\nAPP_PW=%s\nWK_PW=%s\nBK_PW=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" \
    "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" | docker exec -i "$DB_NAME" sh -c "umask 077 && cat > $PW_FILE"
fi
eval "$(docker exec "$DB_NAME" cat "$PW_FILE")"
export TEST_REALTIME_DATABASE_URL="postgresql://replay_realtime:$RT_PW@localhost:$DB_PORT/replay"
export TEST_APP_DATABASE_URL="postgresql://replay_app:$APP_PW@localhost:$DB_PORT/replay"
export TEST_WORKER_DATABASE_URL="postgresql://replay_worker:$WK_PW@localhost:$DB_PORT/replay"
export TEST_BACKUP_DATABASE_URL="postgresql://replay_backup:$BK_PW@localhost:$DB_PORT/replay"

# psql / pg_dump / pg_restore 17: CI installs the PGDG client. Here: the local one when it is version 17, else the
# container's through docker exec (LAUNCH_PSQL; the tests and scripts derive pg_dump / pg_restore from its prefix).
if command -v psql >/dev/null 2>&1 && pg_dump --version 2>/dev/null | grep -q ' 17\.'; then
  PSQL_KIND=local
  unset LAUNCH_PSQL
else
  PSQL_KIND=docker
  export LAUNCH_PSQL="docker exec -i -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGAPPNAME -e PGHOST=127.0.0.1 -e PGPORT=5432 $DB_NAME psql"
fi
echo "psql: $PSQL_KIND"
# psql_db <psql arguments…>: as the owner on the job's database. A `-f <file>` is read from stdin under docker.
psql_db() {
  if [ "$PSQL_KIND" = local ]; then psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"; return; fi
  local args=() file=""
  while [ $# -gt 0 ]; do
    if [ "$1" = -f ]; then file=$2; shift; else args+=("$1"); fi
    shift
  done
  if [ -n "$file" ]; then
    docker exec -i -e PGPASSWORD=postgres "$DB_NAME" psql -h 127.0.0.1 -U postgres -d replay -v ON_ERROR_STOP=1 ${args[@]+"${args[@]}"} -f - <"$file"
  else
    docker exec -i -e PGPASSWORD=postgres "$DB_NAME" psql -h 127.0.0.1 -U postgres -d replay -v ON_ERROR_STOP=1 ${args[@]+"${args[@]}"}
  fi
}

FAILED=()
PASSED=()
SKIPPED=()
INT_COUNTS=()
STOPPED=""
wanted() { # wanted <name>: no --only, or named by it (`test-int` names every int-<package> step)
  [ -z "$ONLY" ] && return 0
  [[ "$ONLY" == *",$1,"* ]] && return 0
  [[ "$1" == int-* && "$ONLY" == *",test-int,"* ]]
}
step() { # step <name> <command…>
  local name=$1; shift
  if [ -n "$STOPPED" ] || ! wanted "$name"; then SKIPPED+=("$name"); return 0; fi
  printf '%-20s ' "$name"
  local start=$SECONDS rc
  # Not `if ( … )`: bash ignores `set -e` inside an `if` condition, and a step would report only its last command.
  ( set -eo pipefail; "$@" ) >"$LOG_DIR/$name.log" 2>&1
  rc=$?
  if [ "$rc" = 0 ]; then
    PASSED+=("$name"); echo "ok    $((SECONDS - start))s"
  else
    FAILED+=("$name"); echo "FAIL  $((SECONDS - start))s  ($LOG_DIR/$name.log)"
  fi
  return "$rc"
}
must() { step "$@" || { wanted "$1" && STOPPED=$1; }; return 0; } # a step whose failure stops the run
counts() { # counts <log>: the node:test totals of a log (summed when it holds more than one run)
  awk '/^# (tests|pass|fail|skipped|cancelled) [0-9]+$/ { n[$2] += $3 }
       END { printf "tests %d, pass %d, fail %d, skipped %d, cancelled %d", n["tests"], n["pass"], n["fail"], n["skipped"], n["cancelled"] }' "$1"
}

install() { pnpm install --frozen-lockfile; }
generate() { pnpm --filter @repo/db generate; }
migrate_seed() {
  pnpm --filter @repo/db migrate:deploy
  pnpm --filter @repo/db seed
  pnpm --filter @repo/db seed:openings
}
catalogue() {
  pnpm --filter @repo/db seed:content -- --apply
  pnpm --filter @repo/db exec tsx scripts/backfill/opening-epd.ts --apply
  pnpm --filter web exec tsx scripts/backfill/legend-practice-seed.ts --apply
  pnpm --filter web exec tsx scripts/backfill/catalog-keys.ts --apply
  pnpm --filter web exec tsx scripts/openings/enrich.ts --apply
  pnpm --filter web exec tsx scripts/openings/popularity.ts --apply
  pnpm --filter web exec tsx scripts/lessons/build.ts --apply --reviewed-by=ci-fixture --publish
  pnpm --filter @repo/db seed:content -- --apply
}
pg_stat() {
  psql_db -c "ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements'"
  docker restart "$DB_NAME"
  wait_db
  psql_db -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
  pnpm --filter @repo/db seed:content -- --apply
}
role_realtime() { psql_db -v rt_password="$RT_PW" -f packages/db/sql/roles.sql; }
roles_p3() {
  psql_db -f packages/db/scripts/roles/socket.p3.sql
  psql_db -v app_password="$APP_PW" -f scripts/db/replay-app-role.sql
  psql_db -f packages/db/scripts/roles/replay_app.p3.sql
  psql_db -v wk_password="$WK_PW" -f packages/db/scripts/roles/replay_worker.sql
  local f
  for f in replay_app.p4 replay_worker.p4 replay_app.p5 replay_app.p6 replay_app.p7 replay_worker.p5 replay_worker.p6 \
    replay_worker.p7 socket.p9 replay_worker.p9 replay_app.p9 socket.p10 replay_worker.p10 socket.p12 replay_worker.p12 \
    replay_app.p10; do
    psql_db -f "packages/db/scripts/roles/$f.sql"
  done
  pnpm --filter @repo/db exec tsx scripts/check-p4-preconditions.ts --url "$DATABASE_URL" --expect-m4
}
roles_p13() {
  psql_db -v bk_password="$BK_PW" -f packages/db/scripts/roles/replay_backup.sql
  psql_db -f packages/db/scripts/roles/replay_app.p13.sql
}
hot_queries() { pnpm tsx scripts/explain-hot-queries.ts; }
hot_queries_p5() { pnpm --filter web exec tsx scripts/explain-hot-queries.ts; }
int_package() { INT_DEFER_SEEDED=1 pnpm --filter "$1" test:int; }
ops_int() {
  shopt -s nullglob
  local f rc=0
  for f in scripts/ops/*.int.test.ts scripts/db/*.int.test.ts; do
    echo "── $f"
    pnpm exec tsx --test "$f" || rc=1 # CI stops at the first red file; here every file runs
  done
  return "$rc"
}
webhook_claim() { pnpm --filter web exec tsx --test lib/webhooks/record.test.ts; }
perf_seed() {
  pnpm --filter @repo/db exec tsx seed/perf-archive.ts --apply
  pnpm --filter @repo/db exec tsx scripts/explain-hot.ts --report "$LOG_DIR/p03-explain.json"
}
seeded_int() {
  (cd packages/db && pnpm exec tsx --test --test-concurrency=1 test/m9.int.test.ts test/p09-personas.int.test.ts)
  (cd packages/domain && pnpm exec tsx --test --test-concurrency=1 test/prefs.int.test.ts test/ratings.int.test.ts test/shares.int.test.ts)
  (cd apps/web && pnpm exec tsx --test --test-concurrency=1 test/api/preferences.int.test.ts test/api/shared-positions.int.test.ts)
}
p6_volume() { pnpm --filter web exec tsx scripts/explain-weakness-volume.ts --seed --json "$LOG_DIR/p06-volume.json"; }

must install install
step env bash scripts/ci/diagnostics.sh env "Postgres container $DB_NAME :$DB_PORT (no app servers)"
must generate generate
must migrate-seed migrate_seed
step catalogue catalogue
step pg-stat pg_stat
step role-realtime role_realtime
step roles-p3 roles_p3
step roles-p13 roles_p13
step hot-queries hot_queries
step hot-queries-p5 hot_queries_p5
# Every package with a `test:int` script, in the order `pnpm -r` runs them.
INT_PACKAGES=$(pnpm -r --workspace-concurrency=1 exec node -e \
  'const p = require("./package.json"); if (p.scripts && p.scripts["test:int"]) console.log(p.name)' 2>/dev/null)
[ -n "$INT_PACKAGES" ] || { echo "no package with a test:int script was found" >&2; FAILED+=("test-int-packages"); }
for pkg in $INT_PACKAGES; do
  name="int-${pkg#@repo/}"
  step "$name" int_package "$pkg"
  [ -f "$LOG_DIR/$name.log" ] && wanted "$name" && [ -z "$STOPPED" ] && INT_COUNTS+=("$(printf '%-20s %s' "$name" "$(counts "$LOG_DIR/$name.log")")")
done
step ops-int ops_int
step webhook-claim webhook_claim
step perf-seed perf_seed
step seeded-int seeded_int
step p6-volume p6_volume

echo
if [ "${#INT_COUNTS[@]}" -gt 0 ]; then
  echo "test:int by package:"
  printf '  %s\n' "${INT_COUNTS[@]}"
  for extra in ops-int seeded-int; do
    [ -f "$LOG_DIR/$extra.log" ] && printf '  %-20s %s\n' "$extra" "$(counts "$LOG_DIR/$extra.log")"
  done
  echo
fi
[ -n "$STOPPED" ] && echo "stopped after: $STOPPED (the steps after it were not run)"
echo "passed:  ${PASSED[*]:-none}"
echo "skipped: ${SKIPPED[*]:-none}"
echo "failed:  ${FAILED[*]:-none}"
exit "${#FAILED[@]}"
