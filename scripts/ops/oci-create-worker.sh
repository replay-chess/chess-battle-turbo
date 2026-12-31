#!/usr/bin/env bash
# Create (or re-point) the production analysis worker VM `replay-chess-worker` (phase-13 plan §7.7, OD-22): A1.Flex
# 2 OCPU / 12 GB / 50 GB boot, private IP 10.42.0.30, Ubuntu 24.04 aarch64, the deploy key. The OWNER runs it; it only
# ever creates resources inside the OCI Always Free allowance and refuses otherwise (nothing on Oracle may cost money).
#
#   scripts/ops/oci-create-worker.sh                      dry run (default): prints the plan, calls nothing
#   scripts/ops/oci-create-worker.sh --live               + read-only `oci` listings and the free-tier arithmetic
#   scripts/ops/oci-create-worker.sh --apply              + launches the VM if the arithmetic passes
#   scripts/ops/oci-create-worker.sh --existing <ocid>    re-point an existing VM (OD-22: P3's dev worker VM): never
#                                                         launches; with --live/--apply checks its shape and the pool
#
# Environment (names as in the plan): TENANCY (the tenancy OCID, also the compartment), A1_EGRESS_SUBNET (the subnet
# OCID of 10.42.0.0/24), UBUNTU_2404_ARM_IMAGE (the image OCID), AD (default tbEj:AP-MUMBAI-1-AD-1),
# SSH_PUBLIC_KEY_FILE (default ~/.ssh/oci_deploy.pub), OCI_RETRY_INTERVAL_S (600: "Out of host capacity" retry pause),
# OCI_RETRY_MAX_S (172800: give up after 48 h).
#
# Checks before every launch attempt: A1 OCPUs after launch ≤ 4, memory ≤ 24 GB, boot + block volumes ≤ 200 GB
# (scripts/ops/oci-free-tier.ts), and no live instance already named replay-chess-worker (a launch whose wait timed out
# must never be repeated into a second VM). The script never runs ssh: the next steps are printed for the owner.
# Exit: 0 done (or dry run) · 1 refused or failed · 2 usage.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TSX="${TSX:-$ROOT/node_modules/.bin/tsx}"
FREE_TIER="$ROOT/scripts/ops/oci-free-tier.ts"

NAME=replay-chess-worker
SHAPE=VM.Standard.A1.Flex
OCPUS=2
MEMORY_GB=12
BOOT_GB=50
PRIVATE_IP=10.42.0.30
AD="${AD:-tbEj:AP-MUMBAI-1-AD-1}"
SSH_PUBLIC_KEY_FILE="${SSH_PUBLIC_KEY_FILE:-$HOME/.ssh/oci_deploy.pub}"
RETRY_INTERVAL_S="${OCI_RETRY_INTERVAL_S:-600}"
RETRY_MAX_S="${OCI_RETRY_MAX_S:-172800}"

MODE=dry-run
EXISTING=""
while [ $# -gt 0 ]; do
  case "$1" in
    --live) [ "$MODE" = apply ] || MODE=live ;;
    --apply) MODE=apply ;;
    --existing)
      EXISTING="${2:-}"
      [ -n "$EXISTING" ] || { echo "--existing needs an instance OCID" >&2; exit 2; }
      shift
      ;;
    -h | --help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *)
      echo "unknown argument: $1 (see --help)" >&2
      exit 2
      ;;
  esac
  shift
done

need() {
  local missing=0 name
  for name in "$@"; do
    if [ -z "${!name:-}" ]; then echo "missing environment variable: $name" >&2; missing=1; fi
  done
  [ "$missing" = 0 ] || exit 2
}

launch_cmd() {
  printf '%s ' oci compute instance launch --compartment-id "${TENANCY:-<TENANCY>}" --availability-domain "$AD" \
    --shape "$SHAPE" --shape-config "{\"ocpus\":$OCPUS,\"memoryInGBs\":$MEMORY_GB}" --display-name "$NAME" \
    --image-id "${UBUNTU_2404_ARM_IMAGE:-<UBUNTU_2404_ARM_IMAGE>}" --subnet-id "${A1_EGRESS_SUBNET:-<A1_EGRESS_SUBNET>}" \
    --assign-public-ip true --private-ip "$PRIVATE_IP" --boot-volume-size-in-gbs "$BOOT_GB" \
    --ssh-authorized-keys-file "$SSH_PUBLIC_KEY_FILE" --wait-for-state RUNNING
  echo
}

next_steps() {
  local ip="$1"
  cat <<STEPS
Next steps (the owner runs them; this script never connects to the VM):
  1. VCN security list of the worker subnet: ingress TCP 3003 from 10.42.0.0/24 only; SSH 22 key-only. The socket
     box's security list: ingress TCP 3002 from 10.42.0.0/24 (the worker's /internal/emit and /internal/load).
  2. ssh -i ~/.ssh/oci_deploy ubuntu@$ip 'sudo ROLE=worker bash -s' < deploy/oci/setup-server.sh
  3. GitHub environment \`production\`: OCI_WORKER_HOST=$ip, WORKER_ENV_FILE (names: deploy/oci/.env.worker.example).
  4. Deploy: .github/workflows/deploy-oci.yml with environment=production, targets=worker.
STEPS
}

if [ "$MODE" = dry-run ]; then
  echo "DRY RUN: nothing is called (no oci, no ssh). Pass --live for read-only checks, --apply to create."
  if [ -n "$EXISTING" ]; then
    echo "Plan: re-point the existing instance $EXISTING as $NAME (OD-22): no launch. --live/--apply check that it is a"
    echo "running $SHAPE with $OCPUS OCPU / $MEMORY_GB GB and that the tenancy stays inside the free allowance;"
    echo "then re-run the setup with ROLE=worker and replace only the env file (nothing else on the VM is wiped)."
  else
    echo "Plan: launch $NAME, $SHAPE $OCPUS OCPU / $MEMORY_GB GB, boot $BOOT_GB GB, private IP $PRIVATE_IP, in $AD:"
    echo "  $(launch_cmd)"
    echo "Refused unless, after the launch: A1 OCPUs ≤ 4, A1 memory ≤ 24 GB, boot + block volumes ≤ 200 GB."
    echo "\"Out of host capacity\" → retry every ${RETRY_INTERVAL_S}s for up to ${RETRY_MAX_S}s."
  fi
  echo "Read-only calls --live would make: oci compute instance list, oci bv boot-volume list, oci bv volume list$([ -n "$EXISTING" ] && echo ', oci compute instance get')."
  exit 0
fi

need TENANCY
command -v oci >/dev/null || { echo "the oci CLI is not on PATH" >&2; exit 2; }
[ -x "$TSX" ] || { echo "tsx not found at $TSX (run pnpm install at the repository root)" >&2; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The current pool (read-only listings).
list_pool() {
  oci compute instance list --compartment-id "$TENANCY" --all > "$WORK/instances.json"
  oci bv boot-volume list --compartment-id "$TENANCY" --availability-domain "$AD" --all > "$WORK/boot.json"
  oci bv volume list --compartment-id "$TENANCY" --all > "$WORK/block.json"
}

# The arithmetic for adding $1 OCPU / $2 GB / $3 GB storage to the last listing.
capacity_check() {
  "$TSX" "$FREE_TIER" capacity --instances "$WORK/instances.json" --boot-volumes "$WORK/boot.json" \
    --block-volumes "$WORK/block.json" --add-ocpus "$1" --add-memory "$2" --add-storage "$3"
}

# The OCID of a live (not terminated) instance named $NAME, from the last listing; empty when there is none.
live_worker_id() {
  node -e '
    const raw = require("fs").readFileSync(process.argv[1], "utf8").trim();
    const rows = raw ? (JSON.parse(raw).data ?? []) : [];
    const hit = rows.find((r) => r["display-name"] === process.argv[2] && !["TERMINATED", "TERMINATING"].includes(r["lifecycle-state"]));
    if (hit) process.stdout.write(hit.id);
  ' "$WORK/instances.json" "$NAME"
}

if [ -n "$EXISTING" ]; then
  oci compute instance get --instance-id "$EXISTING" > "$WORK/existing.json"
  "$TSX" "$FREE_TIER" instance --instance "$WORK/existing.json" || { echo "REFUSED: $EXISTING cannot be the worker VM as it is" >&2; exit 1; }
  list_pool
  capacity_check 0 0 0 || { echo "REFUSED: the tenancy is already outside the free allowance" >&2; exit 1; }
  ip="$(oci compute instance list-vnics --instance-id "$EXISTING" --query 'data[0]."private-ip"' --raw-output)"
  [ "$ip" = "$PRIVATE_IP" ] || echo "WARNING: private IP is $ip, not $PRIVATE_IP: set WORKER_UPSTREAM and ANALYSIS_WORKER_URL to it"
  if [ "$MODE" = apply ]; then
    echo "Re-pointing $EXISTING: nothing to create. The dev box gets its co-located worker back first (compose profile"
    echo "worker, WORKER_UPSTREAM=analysis-worker:3003 on dev) so dev keeps analysing (plan §7.7)."
  fi
  next_steps "$(oci compute instance list-vnics --instance-id "$EXISTING" --query 'data[0]."public-ip"' --raw-output)"
  exit 0
fi

list_pool
existing="$(live_worker_id)"
if [ -n "$existing" ]; then
  echo "REFUSED: an instance named $NAME already exists ($existing); use --existing $existing" >&2
  exit 1
fi
capacity_check "$OCPUS" "$MEMORY_GB" "$BOOT_GB" || { echo "REFUSED: launching $NAME would leave the free allowance" >&2; exit 1; }
if [ "$MODE" = live ]; then
  echo "--live: the launch would pass the checks. Nothing was created (pass --apply)."
  exit 0
fi

need A1_EGRESS_SUBNET UBUNTU_2404_ARM_IMAGE
[ -r "$SSH_PUBLIC_KEY_FILE" ] || { echo "the SSH public key $SSH_PUBLIC_KEY_FILE is not readable" >&2; exit 2; }

started="$(date +%s)"
attempt=0
while :; do
  attempt=$((attempt + 1))
  echo "launch attempt $attempt"
  if oci compute instance launch --compartment-id "$TENANCY" --availability-domain "$AD" \
    --shape "$SHAPE" --shape-config "{\"ocpus\":$OCPUS,\"memoryInGBs\":$MEMORY_GB}" --display-name "$NAME" \
    --image-id "$UBUNTU_2404_ARM_IMAGE" --subnet-id "$A1_EGRESS_SUBNET" --assign-public-ip true \
    --private-ip "$PRIVATE_IP" --boot-volume-size-in-gbs "$BOOT_GB" --ssh-authorized-keys-file "$SSH_PUBLIC_KEY_FILE" \
    --wait-for-state RUNNING > "$WORK/launch.json" 2> "$WORK/launch.err"; then
    break
  fi
  if ! grep -qi "out of host capacity" "$WORK/launch.err" "$WORK/launch.json"; then
    echo "launch failed (not a capacity error):" >&2
    cat "$WORK/launch.err" >&2
    exit 1
  fi
  elapsed=$(($(date +%s) - started))
  if [ "$elapsed" -ge "$RETRY_MAX_S" ]; then
    echo "REFUSED: still out of host capacity after ${elapsed}s ($attempt attempts); try again later" >&2
    exit 1
  fi
  echo "out of host capacity; retrying in ${RETRY_INTERVAL_S}s (elapsed ${elapsed}s of ${RETRY_MAX_S}s)"
  sleep "$RETRY_INTERVAL_S"
  # Re-check before the next attempt: a timed-out launch may have created the VM, and the pool may have changed.
  list_pool
  existing="$(live_worker_id)"
  if [ -n "$existing" ]; then
    echo "an instance named $NAME appeared ($existing): not launching another; continue with --existing $existing" >&2
    exit 1
  fi
  capacity_check "$OCPUS" "$MEMORY_GB" "$BOOT_GB" > /dev/null || { echo "REFUSED: the free allowance changed while waiting" >&2; exit 1; }
done

id="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).data.id)' "$WORK/launch.json")"
echo "created $NAME: $id"
ip="$(oci compute instance list-vnics --instance-id "$id" --query 'data[0]."private-ip"' --raw-output)"
[ "$ip" = "$PRIVATE_IP" ] || echo "WARNING: private IP is $ip, not $PRIVATE_IP"
next_steps "$(oci compute instance list-vnics --instance-id "$id" --query 'data[0]."public-ip"' --raw-output)"
