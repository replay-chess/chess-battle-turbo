#!/usr/bin/env bash
# The restore drill (phase-13 plan §7.6, §8.9 rollback ladder R4, §15 item 8; runbook docs/runbooks/restore-from-backup.md).
#
#   scripts/ops/restore-drill.sh --in <YYYY-MM-DD.dump.age> --identity <age key file> [--sha256 <hex>]
#        [--date YYYY-MM-DD] [--target-env DRILL_DIRECT_URL] [--source-env PROD_DIRECT_URL] [--audit-env <NAME>]
#        [--report-dir <dir>] [--dumped-at <YYYY-MM-DDTHH:MM:SS[.sss]Z>] [--apply] [--no-audit] [--i-am-in-the-window]
#
# Steps: (1) guards: the drill target must be a database whose name starts with `drill`, different from the source, on
# loopback or on a host listed exactly in LAUNCH_ALLOWED_HOSTS (a Neon host also needs --i-am-in-the-window; the launch
# guard, apps/web/scripts/launch/lib/guard.ts); (2) decrypt into a private temp dir with scripts/ops/age-decrypt.ts
# (the npm age library; no `age` binary needed), checking the object's sha256 when given; (3) the TOC: one TABLE DATA
# entry per public table; (4) [--apply] `pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error`
# into the target (destructive for the drill database only; a non-loopback target asks for the typed confirmation
# line first); (5) `verify-counts.ts --mode drill` (P13-D2): every restored table must hold exactly the archive's rows
# (counted by scripts/ops/dump-row-counts.ts from `pg_restore --data-only`), and the live source is compared one-sided
# on the rows that existed at the archive's time; (6) `audit-note.ts backup.restore_drill`
# (the admin feed's "Restore drill passed · 52 tables match", adapter AD-1) into the audit database (default: the source).
# The temp dir (the plaintext dump holds PII) is removed on every exit.
#
# The archive's time: `--dumped-at` (the object's `created-at` metadata, which the BACKUP job writes in UTC), else the
# TOC's "Archive created at" line, listed with TZ=UTC. pg_restore prints the archive's wall clock (pg_dump's local time:
# UTC in the worker container) with the zone label of its OWN TZ, so on a machine in another zone the line says IST
# (or similar) and cannot be trusted as UTC. Without a UTC time the one-sided "rows that existed at the dump" check
# would silently fall back to listing the tables with a creation or day column, so --apply refuses instead and asks
# for --dumped-at (verify-1 re-run CD-1 / tests N3); a dry run warns.
#
# Never here: creating or deleting a Neon branch. Those are owner steps in the runbook, each preceded by its literal
# confirmation line; this script only restores into a database that already exists and that the guard admits.
#
# The tools: BACKUP_PG_RESTORE_CMD (or LAUNCH_PG_RESTORE; default pg_restore; when only LAUNCH_PSQL is set and ends in
# `psql`, the same prefix with `pg_restore`: the local `docker exec … rc-p13-dev-pg` wrapper). Connections go to them as
# libpq variables (never on argv, never printed). Without --apply the script stops after the TOC check (dry run).
#
# Exit: 0 drill passed (or dry run ok) · 1 the drill failed (decrypt, TOC, restore, verify or audit) · 2 usage or a
# refused target · 3 incomplete: P13-D2's verify-counts.ts / audit-note.ts are not in this tree.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB="$REPO/apps/web"
IN="" IDENTITY="" SHA="" DATE="" DUMPED_AT_ARG="" TARGET_ENV="DRILL_DIRECT_URL" SOURCE_ENV="PROD_DIRECT_URL" AUDIT_ENV="" REPORT_DIR=""
APPLY=0 AUDIT=1 WINDOW=0
CONFIRM_PREFIX="I am restoring backup"

die() { echo "restore-drill: $1" >&2; exit "${2:-2}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --in) IN="${2:-}"; shift 2 ;;
    --identity) IDENTITY="${2:-}"; shift 2 ;;
    --sha256) SHA="${2:-}"; shift 2 ;;
    --date) DATE="${2:-}"; shift 2 ;;
    --target-env) TARGET_ENV="${2:-}"; shift 2 ;;
    --source-env) SOURCE_ENV="${2:-}"; shift 2 ;;
    --audit-env) AUDIT_ENV="${2:-}"; shift 2 ;;
    --report-dir) REPORT_DIR="${2:-}"; shift 2 ;;
    --dumped-at) DUMPED_AT_ARG="${2:-}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    --no-audit) AUDIT=0; shift ;;
    --i-am-in-the-window) WINDOW=1; shift ;;
    -h|--help) sed -n '2,35p' "$0"; exit 0 ;;
    *) die "unknown option ${1:0:40}" ;;
  esac
done
if [ -z "$IN" ] || [ -z "$IDENTITY" ]; then die "usage: --in <x.dump.age> --identity <age key file> [--apply] (see --help)"; fi
[ -f "$IN" ] || die "--in does not exist"
for n in "$TARGET_ENV" "$SOURCE_ENV" ${AUDIT_ENV:+"$AUDIT_ENV"}; do
  [[ "$n" =~ ^[A-Z][A-Z0-9_]{0,63}$ ]] || die "an --*-env option needs an environment variable name"
done
AUDIT_ENV="${AUDIT_ENV:-$SOURCE_ENV}"
if [ -z "$DATE" ]; then
  DATE="$(basename "$IN" | grep -Eo '^[0-9]{4}-[0-9]{2}-[0-9]{2}' || true)"
fi
[[ "$DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "--date YYYY-MM-DD is needed when the file name does not start with one"
if [ -n "$DUMPED_AT_ARG" ] && ! [[ "$DUMPED_AT_ARG" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$ ]]; then
  die "--dumped-at must be a UTC instant YYYY-MM-DDTHH:MM:SS[.sss]Z (the object's created-at metadata)"
fi
WINDOW_FLAG=()
[ "$WINDOW" = 1 ] && WINDOW_FLAG=(--i-am-in-the-window)

tsx_web() { (cd "$WEB" && pnpm exec tsx "$@"); }

# ── (1) guards: names and host:port/db only, never a URL ───────────────────────────────────────────────────────────
# shellcheck disable=SC2016 # TypeScript, not shell: its ${…} are template literals
GUARD_TS='
import { assertDbTargetAllowed, assertDistinctDatabases, describeDbTarget, isLoopbackHost } from "./scripts/launch/lib/guard.ts";
const [target, source, window] = process.argv.slice(1);
const t = process.env[target]; const s = process.env[source];
try {
  const g = assertDbTargetAllowed(t, { lists: ["LAUNCH_ALLOWED_HOSTS"], label: target, argv: window === "1" ? ["--i-am-in-the-window"] : [] });
  assertDbTargetAllowed(s, { lists: ["LAUNCH_ALLOWED_HOSTS"], label: source, argv: window === "1" ? ["--i-am-in-the-window"] : [] });
  assertDistinctDatabases(s, t, [source, target]);
  const db = decodeURIComponent(new URL(t).pathname.replace(/^\//, ""));
  if (!/^drill[a-z0-9_-]{0,40}$/.test(db)) throw new Error(`${target} must name a drill database (drill…), not ${db}`);
  console.log(`${describeDbTarget(t, target)}\t${isLoopbackHost(g.host) ? "loopback" : "remote"}\t${describeDbTarget(s, source)}`);
} catch (e) { console.error(`restore-drill: refused: ${e.message}`); process.exit(2); }
'
GUARD_OUT="$(tsx_web -e "$GUARD_TS" "$TARGET_ENV" "$SOURCE_ENV" "$WINDOW")" || exit 2
IFS=$'\t' read -r TARGET_LABEL TARGET_KIND SOURCE_LABEL <<<"$GUARD_OUT"
echo "restore-drill $DATE: target $TARGET_LABEL ($TARGET_KIND), source $SOURCE_LABEL"

# ── tools ───────────────────────────────────────────────────────────────────────────────────────────────────────────
RESTORE_CMD="${BACKUP_PG_RESTORE_CMD:-${LAUNCH_PG_RESTORE:-}}"
if [ -z "$RESTORE_CMD" ]; then
  if [ -n "${LAUNCH_PSQL:-}" ] && [[ "$LAUNCH_PSQL" =~ (^|[[:space:]])psql$ ]]; then RESTORE_CMD="${LAUNCH_PSQL%psql}pg_restore"; else RESTORE_CMD="pg_restore"; fi
fi
read -r -a RESTORE <<<"$RESTORE_CMD"
command -v "${RESTORE[0]}" >/dev/null || die "${RESTORE[0]} is not on PATH (set BACKUP_PG_RESTORE_CMD)" 1

# ── (2) decrypt into a private temp dir ─────────────────────────────────────────────────────────────────────────────
WORK="$(mktemp -d "${TMPDIR:-/tmp}/restore-drill.XXXXXX")"
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT INT TERM
DUMP="$WORK/$DATE.dump"
(cd "$REPO" && pnpm exec tsx scripts/ops/age-decrypt.ts --identity "$IDENTITY" --in "$IN" --out "$DUMP" ${SHA:+--sha256 "$SHA"}) || die "decryption failed" 1

# ── (3) the TOC ─────────────────────────────────────────────────────────────────────────────────────────────────────
TOC="$(TZ=UTC "${RESTORE[@]}" --list <"$DUMP")" || die "pg_restore --list failed: not a pg_dump custom archive" 1
TABLES="$(grep -Ec '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA public ' <<<"$TOC" || true)"
ENTRIES="$(grep -Evc '^(;|$)' <<<"$TOC" || true)"
[ "${TABLES:-0}" -gt 0 ] || die "the archive has no TABLE DATA entry" 1
ARCHIVE_LINE="$(grep -m1 -E '^;[[:space:]]*Archive created at ' <<<"$TOC" || true)"
DUMPED_AT="$(sed -nE 's/^;[[:space:]]*Archive created at ([0-9]{4}-[0-9]{2}-[0-9]{2}) ([0-9]{2}:[0-9]{2}:[0-9]{2}) (UTC|GMT|Etc\/UTC|\+00|Z)[[:space:]]*$/\1T\2Z/p' <<<"$ARCHIVE_LINE")"
ZONE="$(sed -nE 's/^;[[:space:]]*Archive created at [0-9-]+ [0-9:]+ (.*[^[:space:]])[[:space:]]*$/\1/p' <<<"$ARCHIVE_LINE")"
if [ -n "$DUMPED_AT_ARG" ]; then
  DUMPED_AT="$DUMPED_AT_ARG"
fi
echo "archive: $ENTRIES TOC entries, $TABLES tables with data${DUMPED_AT:+, taken $DUMPED_AT}"
if [ -z "$DUMPED_AT" ]; then
  NO_TIME="the archive's time is unknown in UTC (pg_restore printed zone '${ZONE:-none}'); pass --dumped-at with the object's created-at metadata"
  [ "$APPLY" = 1 ] && die "$NO_TIME" 1
  echo "restore-drill: warning: $NO_TIME" >&2
fi
if [ "$APPLY" != 1 ]; then
  echo "dry run: nothing restored (pass --apply)"
  exit 0
fi

# ── (4) restore (destructive for the drill database only) ───────────────────────────────────────────────────────────
if [ "$TARGET_KIND" != "loopback" ]; then
  LINE="$CONFIRM_PREFIX $DATE into $TARGET_LABEL, which is not production"
  echo "This replaces every object in $TARGET_LABEL. Type exactly:"
  echo "  $LINE"
  read -r TYPED </dev/tty || die "no confirmation" 1
  [ "$TYPED" = "$LINE" ] || die "confirmation did not match: nothing restored" 1
fi
# shellcheck disable=SC2016 # JavaScript (template literals)
PGENV_TS='
const u = new URL(process.env[process.argv[1]]);
const out = { PGHOST: u.hostname.replace(/^\[|\]$/g, ""), PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username),
  PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)), PGAPPNAME: "restore-drill" };
for (const [p, n] of [["sslmode", "PGSSLMODE"], ["channel_binding", "PGCHANNELBINDING"], ["options", "PGOPTIONS"]]) { const v = u.searchParams.get(p); if (v) out[n] = v; }
process.stdout.write(Object.entries(out).map(([k, v]) => `${k}=${v}\0`).join(""));
'
STARTED=$SECONDS
(
  while IFS= read -r -d '' kv; do export "${kv?}"; done < <(node -e "$PGENV_TS" "$TARGET_ENV")
  "${RESTORE[@]}" --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname="$PGDATABASE" <"$DUMP"
) || die "pg_restore failed: the drill database is incomplete" 1
echo "restored in $((SECONDS - STARTED)) s"
# The archive's own row count per table (integrity: the restore must bring back exactly these rows). Row values never
# leave the pipe: the counter keeps table names and numbers only.
COUNTS="$WORK/dump-counts.json"
set +e
"${RESTORE[@]}" --data-only --file=- <"$DUMP" | (cd "$REPO" && pnpm exec tsx scripts/ops/dump-row-counts.ts) >"$COUNTS"
COUNT_RC=("${PIPESTATUS[@]}")
set -e
if [ "${COUNT_RC[0]}" != 0 ] || [ "${COUNT_RC[1]}" != 0 ]; then
  die "could not count the archive's rows (pg_restore ${COUNT_RC[0]}, counter ${COUNT_RC[1]})" 1
fi

# ── (5) verify against the source, (6) the audit row ────────────────────────────────────────────────────────────────
if [ ! -f "$WEB/scripts/launch/verify-counts.ts" ] || [ ! -f "$WEB/scripts/launch/audit-note.ts" ]; then
  echo "restore-drill: incomplete: verify-counts.ts / audit-note.ts (P13-D2) are not in this tree" >&2
  exit 3
fi
VERIFY_ARGS=(--mode drill --label "restore-drill-$DATE" --source-env "$SOURCE_ENV" --drill-env "$TARGET_ENV" --dump-counts "$COUNTS" --json ${WINDOW_FLAG[@]+"${WINDOW_FLAG[@]}"})
VERIFY_ARGS+=(--dumped-at "$DUMPED_AT")
[ -n "$REPORT_DIR" ] && VERIFY_ARGS+=(--report-dir "$REPORT_DIR")
set +e
VERIFY_JSON="$(tsx_web scripts/launch/verify-counts.ts "${VERIFY_ARGS[@]}")"
VERIFY_RC=$?
set -e
[ "$VERIFY_RC" -le 1 ] || die "verify-counts refused or failed to run (exit $VERIFY_RC)" 1
# shellcheck disable=SC2016 # JavaScript (template literals)
SUMMARY="$(node -e '
let r; try { r = JSON.parse(process.argv[1]); } catch { process.exit(1); }
const t = Object.keys(r.tables ?? {});
// failures are "<check>:<table>" (count, identity_digest, …) plus whole-run checks without a table
const bad = new Set((r.failures ?? []).map((f) => String(f).split(":")[1]).filter((x) => x && t.includes(x))).size;
console.log(`${r.ok === true ? "true" : "false"} ${t.length} ${bad}`);
' "$VERIFY_JSON")" || die "verify-counts printed no report" 1
read -r OK NTABLES NBAD <<<"$SUMMARY"
echo "verify-counts --mode drill: ok=$OK, $NTABLES tables, $NBAD differ"
if [ "$AUDIT" = 1 ]; then
  META=(--meta "ok=$OK" --meta "tables=$NTABLES")
  [ "$NBAD" != 0 ] && META+=(--meta "tablesDiffer=$NBAD")
  tsx_web scripts/launch/audit-note.ts --action backup.restore_drill "${META[@]}" --target-id "drill-$DATE" --target-env "$AUDIT_ENV" --apply ${WINDOW_FLAG[@]+"${WINDOW_FLAG[@]}"} \
    || die "the audit row was not written" 1
fi
[ "$OK" = "true" ] || die "drill FAILED: $NBAD of $NTABLES tables differ" 1
echo "drill passed: $NTABLES tables match"
