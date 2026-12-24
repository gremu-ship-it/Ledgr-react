#!/bin/sh
# Run R13 evidence inside a disposable, verified loopback-only network namespace.
# The outer user namespace grants only namespace-local CAP_NET_ADMIN so lo can
# be brought up; a nested single-ID user namespace runs the suite as UID/GID 1
# (mapped back to the invoking host user) so embedded PostgreSQL never runs as
# root. No network interface or route other than loopback is made available.
set -eu

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/ci/run-r13-isolated.sh <command> [args...]" >&2
  exit 2
fi

for tool in unshare ip python3 node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "BLOCKED: R13 isolation requires $tool; refusing to run without a network boundary." >&2
    exit 2
  fi
done

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
PROBE_SCRIPT="$SCRIPT_DIR/verify-r13-netns.py"
PARENT_NETNS=$(readlink /proc/self/ns/net)
NODE_BIN=$(dirname -- "$(command -v node)")
SAFE_PATH="$NODE_BIN:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
SAFE_HOME=${HOME:-/tmp}

# First namespace: new network namespace owned by a user namespace. Only lo is
# brought up. The shared probe checks namespace identity, all interfaces and
# routes, a real local TCP positive control, IPv4/IPv6 egress, and an explicit
# DNS query to every configured resolver. The shell then creates a child user
# namespace that maps its current UID/GID to inside UID/GID 1, preserving access
# to the invoking user's workspace while satisfying the database harness's
# non-root requirement.
exec unshare --user --map-root-user --net --fork --kill-child -- \
  sh -eu -c '
    parent_netns=$1
    safe_path=$2
    safe_home=$3
    probe_script=$4
    repo_root=$5
    shift 5

    ip link set lo up
    python3 "$probe_script" "$parent_netns"
    netns=$(readlink /proc/self/ns/net)
    if [ "$netns" = "$parent_netns" ]; then
      echo "BLOCKED: R13 network namespace is not distinct from the caller." >&2
      exit 2
    fi

    exec unshare --user --map-user=1 --map-group=1 --fork --kill-child -- \
      sh -eu -c '\''
        expected_netns=$1
        safe_path=$2
        safe_home=$3
        repo_root=$4
        parent_netns=$5
        shift 5
        if [ "$(id -u)" -eq 0 ] || [ "$(readlink /proc/self/ns/net)" != "$expected_netns" ]; then
          echo "BLOCKED: R13 test process is root or left the verified network namespace." >&2
          exit 2
        fi
        cd "$repo_root"
        printf "R13 process identity/boundary: PASS uid=%s netns=%s\\n" "$(id -u)" "$(readlink /proc/self/ns/net)"
        exec env -i "PATH=$safe_path" "HOME=$safe_home" TMPDIR=/tmp LEDGR_TEST_ENV=local \
          R13_PARENT_NETNS="$parent_netns" "$@"
      '\'' sh "$netns" "$safe_path" "$safe_home" "$repo_root" "$parent_netns" "$@"
  ' sh "$PARENT_NETNS" "$SAFE_PATH" "$SAFE_HOME" "$PROBE_SCRIPT" "$REPO_ROOT" "$@"
