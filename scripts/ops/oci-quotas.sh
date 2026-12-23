#!/usr/bin/env bash
# Check (and only if P1 skipped them, create) the tenancy's compute quotas (phase-13 plan §7.7, D18): every compute core
# and memory family zeroed, then standard-a1-core-count = 4 and standard-a1-memory-count = 24, so nothing outside the
# Always Free A1 allowance can ever be launched. The expected statements live in scripts/ops/oci-free-tier.ts.
#
#   scripts/ops/oci-quotas.sh [--check]            offline (default): prints the expected statements and the read-only
#                                                  calls --live would make; calls nothing
#   scripts/ops/oci-quotas.sh --check --live       reads the tenancy's quota policies (read-only) and checks them
#   scripts/ops/oci-quotas.sh --apply              reads them; when the check fails and NO policy named
#                                                  replay-chess-free-tier exists, creates that policy, then re-checks.
#                                                  An existing policy is never edited (the owner does that in the
#                                                  console), so --apply refuses then.
#
# Environment: TENANCY (the tenancy OCID; quotas live in the root compartment). Exit: 0 ok · 1 check failed or refused ·
# 2 usage.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TSX="${TSX:-$ROOT/node_modules/.bin/tsx}"
FREE_TIER="$ROOT/scripts/ops/oci-free-tier.ts"
POLICY_NAME=replay-chess-free-tier

MODE=offline
while [ $# -gt 0 ]; do
  case "$1" in
    --check) ;;
    --live) [ "$MODE" = apply ] || MODE=live ;;
    --apply) MODE=apply ;;
    -h | --help)
      sed -n '2,16p' "$0"
      exit 0
      ;;
    *)
      echo "unknown argument: $1 (see --help)" >&2
      exit 2
      ;;
  esac
  shift
done

[ -x "$TSX" ] || { echo "tsx not found at $TSX (run pnpm install at the repository root)" >&2; exit 2; }

if [ "$MODE" = offline ]; then
  echo "OFFLINE: nothing is called. Expected quota statements (policy $POLICY_NAME, root compartment):"
  "$TSX" "$FREE_TIER" statements | node -e 'for (const s of JSON.parse(require("fs").readFileSync(0, "utf8"))) console.log("  " + s)'
  echo "--live reads: oci limits quota list --compartment-id <TENANCY> --all; oci limits quota get --quota-id <id> (each)."
  exit 0
fi

[ -n "${TENANCY:-}" ] || { echo "missing environment variable: TENANCY" >&2; exit 2; }
command -v oci >/dev/null || { echo "the oci CLI is not on PATH" >&2; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Every policy's `quota get` answer as one JSON array in $WORK/policies.json; the list itself in $WORK/list.json.
read_policies() {
  oci limits quota list --compartment-id "$TENANCY" --all > "$WORK/list.json"
  local ids id first=1
  ids="$(node -e '
    const raw = require("fs").readFileSync(process.argv[1], "utf8").trim();
    for (const q of raw ? (JSON.parse(raw).data ?? []) : []) console.log(q.id);
  ' "$WORK/list.json")"
  printf '[' > "$WORK/policies.json"
  for id in $ids; do
    [ "$first" = 1 ] || printf ',' >> "$WORK/policies.json"
    first=0
    oci limits quota get --quota-id "$id" >> "$WORK/policies.json"
  done
  printf ']' >> "$WORK/policies.json"
}

check() {
  "$TSX" "$FREE_TIER" quotas --quotas "$WORK/policies.json"
}

read_policies
if check; then
  exit 0
fi
if [ "$MODE" = live ]; then
  exit 1
fi

existing="$(node -e '
  const raw = require("fs").readFileSync(process.argv[1], "utf8").trim();
  const hit = (raw ? (JSON.parse(raw).data ?? []) : []).find((q) => q.name === process.argv[2]);
  if (hit) process.stdout.write(hit.id);
' "$WORK/list.json" "$POLICY_NAME")"
if [ -n "$existing" ]; then
  echo "REFUSED: a policy named $POLICY_NAME exists ($existing) but does not hold the expected statements;" >&2
  echo "fix it in the OCI console (this script never edits an existing policy)." >&2
  exit 1
fi

"$TSX" "$FREE_TIER" statements > "$WORK/statements.json"
echo "creating quota policy $POLICY_NAME in the root compartment"
oci limits quota create --compartment-id "$TENANCY" --name "$POLICY_NAME" \
  --description "Replay Chess: only the Always Free A1 allowance (phase-13 plan D18)" \
  --statements "file://$WORK/statements.json" > /dev/null
read_policies
check
