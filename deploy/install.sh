#!/usr/bin/env bash
# Builds vision-board for the server's architecture, copies it over with scp and installs it as a
# systemd service over ssh. Running it again upgrades the binary and restarts the service.
#
# Usage:
#   deploy/install.sh [options] user@host
#
# Options:
#   --addr ADDR      address the service listens on (default 127.0.0.1:6758)
#   --port PORT      ssh port (default: from your ssh config, usually 22)
#   --identity FILE  ssh private key to use
#   --uninstall      stop and remove the service and the binary
#   -h, --help       show this help
#
# Requirements: Go locally; ssh access to a Linux server with systemd, as root or as a user with sudo rights.
set -euo pipefail

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; }

ADDR=""
UNINSTALL=0
TARGET=""
SSH_OPTS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --addr) ADDR="${2:?--addr needs a value}"; shift 2 ;;
    --port) SSH_OPTS+=(-p "${2:?--port needs a value}"); shift 2 ;;
    --identity) SSH_OPTS+=(-i "${2:?--identity needs a value}"); shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    *) [[ -z "$TARGET" ]] || { echo "only one host can be given" >&2; exit 2; }; TARGET="$1"; shift ;;
  esac
done
[[ -n "$TARGET" ]] || { usage >&2; exit 2; }
if [[ -n "$ADDR" && ! "$ADDR" =~ ^[A-Za-z0-9.:\[\]-]*:[0-9]+$ ]]; then
  echo "--addr must look like HOST:PORT, e.g. 127.0.0.1:6758 or :6758" >&2
  exit 2
fi

cd "$(dirname "$0")/.."
# A short path under /tmp: ssh limits the control socket path to 104 bytes, and macOS's $TMPDIR is too long.
LOCAL_TMP="$(mktemp -d /tmp/vb.XXXXXX)"
# One shared ssh connection for every step, so a password or key passphrase is asked at most once.
SSH_OPTS+=(-o ControlMaster=auto -o "ControlPath=$LOCAL_TMP/%C" -o ControlPersist=120)
cleanup() {
  ssh "${SSH_OPTS[@]}" -O exit "$TARGET" >/dev/null 2>&1 || true
  rm -rf "$LOCAL_TMP"
}
trap cleanup EXIT

# scp takes the port as -P instead of -p.
SCP_OPTS=()
for ((i = 0; i < ${#SSH_OPTS[@]}; i++)); do
  if [[ "${SSH_OPTS[i]}" == "-p" ]]; then SCP_OPTS+=(-P); else SCP_OPTS+=("${SSH_OPTS[i]}"); fi
done

remote() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }
# With a terminal, so sudo can ask for a password.
remote_tty() { ssh -t "${SSH_OPTS[@]}" "$TARGET" "$@"; }

echo "==> connecting to $TARGET"
remote true

# Root needs no sudo (minimal Debian installs often have no sudo at all).
if [[ "$(remote id -u)" == 0 ]]; then
  SUDO=""
elif remote 'command -v sudo >/dev/null'; then
  SUDO="sudo"
else
  echo "$TARGET is not root and the server has no sudo: connect as root or install sudo" >&2
  exit 1
fi
PASSWORD_NOTE="${SUDO:+ (sudo may ask for your password)}"

if [[ "$UNINSTALL" == 1 ]]; then
  echo "==> removing the service$PASSWORD_NOTE"
  remote_tty "$SUDO sh -c 'systemctl disable --now vision-board 2>/dev/null || true;
    rm -f /etc/systemd/system/vision-board.service;
    rm -rf /etc/systemd/system/vision-board.service.d;
    rm -f /usr/local/bin/vision-board;
    systemctl daemon-reload'"
  echo "==> removed"
  exit 0
fi

case "$(remote uname -m)" in
  x86_64 | amd64) ARCH=amd64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "unsupported server architecture" >&2; exit 1 ;;
esac
remote 'command -v systemctl >/dev/null' || { echo "the server has no systemd (systemctl not found)" >&2; exit 1; }

echo "==> building for linux/$ARCH"
VERSION="$(git describe --tags --always --dirty 2>/dev/null || echo dev)"
CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o "$LOCAL_TMP/vision-board" .

# The server-side install step, run as root.
cat >"$LOCAL_TMP/setup.sh" <<EOF
set -eu
cd "\$(dirname "\$0")"
install -m 0755 vision-board /usr/local/bin/vision-board
install -m 0644 vision-board.service /etc/systemd/system/vision-board.service
if [ -n "$ADDR" ]; then
  mkdir -p /etc/systemd/system/vision-board.service.d
  printf '[Service]\nEnvironment=VISION_BOARD_ADDR=%s\n' "$ADDR" >/etc/systemd/system/vision-board.service.d/addr.conf
fi
systemctl daemon-reload
systemctl enable vision-board >/dev/null
systemctl restart vision-board
sleep 1
systemctl is-active --quiet vision-board || { systemctl status vision-board --no-pager; exit 1; }
/usr/local/bin/vision-board -version
EOF

REMOTE_TMP="$(remote mktemp -d)"
echo "==> copying files to $TARGET:$REMOTE_TMP"
scp -q "${SCP_OPTS[@]}" "$LOCAL_TMP/vision-board" deploy/vision-board.service "$LOCAL_TMP/setup.sh" "$TARGET:$REMOTE_TMP/"

echo "==> installing$PASSWORD_NOTE"
# Runs in the user's login shell (which may be zsh, where "status" is read-only), so keep it plain.
remote_tty "$SUDO sh '$REMOTE_TMP/setup.sh'; rc=\$?; rm -rf '$REMOTE_TMP'; exit \$rc"

# Health check from the server itself (the service usually listens on localhost only).
LISTEN="$(remote 'systemctl show vision-board -p Environment --value' | tr ' ' '\n' | sed -n 's/^VISION_BOARD_ADDR=//p' | tail -1)"
LISTEN="${LISTEN:-127.0.0.1:6758}"
CHECK_URL="http://${LISTEN/#:/127.0.0.1:}/"
CHECK_URL="${CHECK_URL/0.0.0.0/127.0.0.1}"
if remote "command -v curl >/dev/null && curl -fsS -o /dev/null '$CHECK_URL'"; then
  echo "==> done: vision-board ($VERSION) is running and answering on $LISTEN"
else
  echo "==> installed and running (could not check $CHECK_URL from the server; is curl installed?)"
fi
echo "    logs:   ssh $TARGET journalctl -u vision-board -f"
if [[ "$LISTEN" == 127.0.0.1:* || "$LISTEN" == localhost:* ]]; then
  echo "    It listens on localhost only: point a Cloudflare Tunnel or a reverse proxy (Caddy, nginx) at http://$LISTEN."
fi
