#!/usr/bin/env bash
# One-time setup for a fresh OCI Ampere A1 (arm64) Ubuntu 24.04 instance, for one of two roles (phase-13 plan §3.2):
#
#   ROLE=socket (default)  the socket box (replay-chess, replay-chess-dev): Caddy on 80/443 (tcp + udp for HTTP/3), the
#                          websocket on 3002 from the VCN only (the worker VM's /internal/emit and /internal/load), and
#                          the worker-idle.slice the dev box's co-located analysis worker runs in.
#   ROLE=worker            the worker VM (replay-chess-worker): no 80/443; 3003 from the VCN only (the socket box's
#                          Caddy and finish kick). No worker-idle.slice: nothing else runs on that VM.
#
# Both roles: a `deploy` user (with ubuntu's authorized SSH keys), Docker, 2 GB swap, key-only SSH without root login,
# /opt/replay-chess. OCI images log in as `ubuntu` with sudo, not root:
#   ssh -i ~/.ssh/oci_deploy ubuntu@<server-ip> 'sudo ROLE=socket bash -s' < deploy/oci/setup-server.sh
#   ssh -i ~/.ssh/oci_deploy ubuntu@<worker-ip> 'sudo ROLE=worker bash -s' < deploy/oci/setup-server.sh
# VCN_CIDR (default 10.42.0.0/24) is the private subnet both prod boxes sit in.
#
# On a box that is already set up:
#   … 'sudo bash -s -- --worker-slice' < deploy/oci/setup-server.sh            only the slice (idempotent, restarts nothing)
#   … 'sudo ROLE=worker bash -s -- --firewall' < deploy/oci/setup-server.sh    only the role's firewall rules (idempotent)
# Anywhere (no root, changes nothing): ROLE=worker bash deploy/oci/setup-server.sh --print-rules
#   prints the role's iptables rules (scripts/ops/oci-scripts.test.ts checks them).
set -euo pipefail

DEPLOY_USER=deploy
APP_DIR=/opt/replay-chess
ROLE="${ROLE:-socket}"
VCN_CIDR="${VCN_CIDR:-10.42.0.0/24}"

case "$ROLE" in
  socket | worker) ;;
  *)
    echo "ROLE must be socket or worker (got '$ROLE')" >&2
    exit 2
    ;;
esac

# The INPUT rules of the role, one iptables argument list per line (each is applied as `iptables -I INPUT 1 <rule>`).
# OCI's Ubuntu image ships INPUT rules that REJECT everything but SSH, on top of the VCN security list; these open
# exactly what the role needs. The security list must hold the same rules (phase-13 plan §7.7).
input_rules() {
  if [ "$ROLE" = socket ]; then
    echo "-p tcp -m multiport --dports 80,443 -j ACCEPT"
    echo "-p udp --dport 443 -j ACCEPT"
    echo "-p tcp -s $VCN_CIDR --dport 3002 -j ACCEPT"
  else
    # The worker container uses the VM's network (deploy/oci/worker/docker-compose.yml: network_mode host), so this
    # INPUT rule is what admits the socket box's Caddy and kick; nothing else reaches 3003.
    echo "-p tcp -s $VCN_CIDR --dport 3003 -j ACCEPT"
  fi
}

# Socket role only: a port Docker publishes (websocket on WS_PRIVATE_BIND:3002) is DNATed in PREROUTING and filtered
# in FORWARD, never in INPUT, so the INPUT rule above does not guard it. DOCKER-USER (which Docker never flushes) drops
# 3002 arriving on the external interface from anywhere outside the VCN; Caddy → websocket over the docker bridge does
# not enter on that interface and is untouched.
docker_user_rule() {
  local ext_if="$1"
  echo "-i $ext_if -p tcp --dport 3002 ! -s $VCN_CIDR -j DROP"
}

external_interface() {
  ip route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}'
}

if [ "${1:-}" = "--print-rules" ]; then
  echo "# ROLE=$ROLE VCN_CIDR=$VCN_CIDR"
  input_rules | sed 's/^/iptables -I INPUT 1 /'
  if [ "$ROLE" = socket ]; then docker_user_rule '<external interface>' | sed 's/^/iptables -I DOCKER-USER 1 /'; fi
  exit 0
fi

apply_firewall() {
  local rule
  while IFS= read -r rule; do
    # shellcheck disable=SC2086 # the rule is a list of iptables arguments
    if ! iptables -C INPUT $rule 2>/dev/null; then iptables -I INPUT 1 $rule; fi
  done < <(input_rules)
  if [ "$ROLE" = socket ] && iptables -L DOCKER-USER -n >/dev/null 2>&1; then
    local ext_if
    ext_if="$(external_interface)"
    if [ -z "$ext_if" ]; then
      echo "no default route interface found: DOCKER-USER rule for 3002 not added" >&2
      exit 1
    fi
    rule="$(docker_user_rule "$ext_if")"
    # shellcheck disable=SC2086
    if ! iptables -C DOCKER-USER $rule 2>/dev/null; then iptables -I DOCKER-USER 1 $rule; fi
  fi
  netfilter-persistent save
}

# The analysis worker's CPU slice (phase-03 plan P3-D8): CPUWeight=idle sets cpu.idle=1 on the cgroup, so under
# cgroup v2 the worker container (compose `cgroup_parent: worker-idle.slice`) only gets CPU the socket container
# does not want. systemd nests a dashed slice under its prefix (worker.slice/worker-idle.slice). Check: cat /sys/fs/cgroup/worker.slice/worker-idle.slice/cpu.idle  → 1
worker_slice() {
  cat > /etc/systemd/system/worker-idle.slice <<'UNIT'
[Unit]
Description=Replay Chess analysis worker (idle CPU weight; phase-03 plan P3-D8)
Before=slices.target

[Slice]
CPUWeight=idle
UNIT
  systemctl daemon-reload
  systemctl start worker-idle.slice
  echo "worker-idle.slice: cpu.idle=$(cat /sys/fs/cgroup/worker.slice/worker-idle.slice/cpu.idle 2>/dev/null || echo '?')"
}

if [ "${1:-}" = "--worker-slice" ]; then
  worker_slice
  exit 0
fi

if [ "${1:-}" = "--firewall" ]; then
  apply_firewall
  exit 0
fi

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl unattended-upgrades netfilter-persistent

# Open the role's ports and persist the rules before Docker adds its own chains (Docker recreates those on every
# start). The DOCKER-USER rule is added once Docker exists (below).
apply_firewall

# Docker Engine + compose plugin
curl -fsSL https://get.docker.com | sh

# Now that Docker created DOCKER-USER: the socket role's 3002 guard, persisted with the rest.
apply_firewall

# Deploy user, reusing the SSH key OCI put on the ubuntu user
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"
mkdir -p /home/$DEPLOY_USER/.ssh
cp /home/ubuntu/.ssh/authorized_keys /home/$DEPLOY_USER/.ssh/authorized_keys
chown -R $DEPLOY_USER:$DEPLOY_USER /home/$DEPLOY_USER/.ssh
chmod 700 /home/$DEPLOY_USER/.ssh
chmod 600 /home/$DEPLOY_USER/.ssh/authorized_keys

mkdir -p "$APP_DIR"
chown $DEPLOY_USER:$DEPLOY_USER "$APP_DIR"

# 2 GB swap as a cushion for memory spikes
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo "/swapfile none swap sw 0 0" >> /etc/fstab
fi

# Key-only SSH, no root login. sshd uses the first value it sees, and the
# 00- drop-in is read before the image's 50-cloud-init.conf.
cat > /etc/ssh/sshd_config.d/00-hardening.conf <<'CONF'
PasswordAuthentication no
PermitRootLogin no
CONF
systemctl restart ssh

if [ "$ROLE" = socket ]; then
  worker_slice
fi

echo "Done (ROLE=$ROLE). Log in as: ssh $DEPLOY_USER@<server-ip>"
