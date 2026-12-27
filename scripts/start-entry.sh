#!/usr/bin/env bash
# Launch, stop, check status, or restart the Entry double-entry bookkeeping server on Linux or macOS.
# Designed for direct terminal use as well as systemd and launchd startup services.
#
# Usage:
#   ./scripts/start-entry.sh            # Start Entry in the foreground (used by launchd/systemd)
#   ./scripts/start-entry.sh restart    # Restart Entry (restarts service if installed, or stops PORT & starts fresh)
#   ./scripts/start-entry.sh stop       # Stop running Entry server on PORT
#   ./scripts/start-entry.sh status     # Check if Entry is running on PORT

set -euo pipefail

ACTION="${1:-start}"
case "$ACTION" in
  start|--start) shift || true; ACTION="start" ;;
  restart|--restart) shift || true; ACTION="restart" ;;
  stop|--stop) shift || true; ACTION="stop" ;;
  status|--status) shift || true; ACTION="status" ;;
  -h|--help)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    echo "Unknown command: $ACTION" >&2
    echo "Usage: $0 [start|restart|stop|status] [Node arguments for start]" >&2
    exit 2
    ;;
esac

# Resolve repository root even when called via symlink or another working directory
SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE" ]]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
REPO_DIR="$(cd -P "$SCRIPT_DIR/.." && pwd)"

# Ensure common binary paths are available under minimal systemd/launchd environments
# (needed for node, tesseract, pdftotext, pdftoppm, and swiftc)
EXTRA_PATHS=(
  "/opt/homebrew/bin"
  "/opt/homebrew/sbin"
  "/usr/local/bin"
  "/usr/local/sbin"
  "$HOME/.volta/bin"
  "$HOME/.asdf/shims"
  "$HOME/.fnm/current/bin"
  "$HOME/.local/bin"
)
for p in "${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" ]] && [[ ":$PATH:" != *":$p:"* ]]; then
    export PATH="$p:$PATH"
  fi
done

# Support nvm installations when launched non-interactively
if ! command -v node >/dev/null 2>&1 && [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1d "$HOME/.nvm/versions/node"/v* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" && -x "$NVM_LATEST/bin/node" ]]; then
    export PATH="$NVM_LATEST/bin:$PATH"
  fi
fi

# Capture service-manager-owned logging metadata before loading .env. A local
# environment file must not make diagnostics claim a different destination from
# the stdout/stderr routing configured by launchd or systemd.
SERVICE_LOG_MODE="${ENTRY_LOG_MODE:-}"
SERVICE_LOG_MANAGER="${ENTRY_LOG_MANAGER:-}"
SERVICE_LOG_SCOPE="${ENTRY_LOG_SCOPE:-}"
SERVICE_LOG_UNIT="${ENTRY_LOG_UNIT:-}"
SERVICE_ERR_LOG="${ENTRY_ERR_LOG:-}"
SERVICE_OUT_LOG="${ENTRY_OUT_LOG:-}"
readonly SERVICE_LOG_MODE SERVICE_LOG_MANAGER SERVICE_LOG_SCOPE SERVICE_LOG_UNIT SERVICE_ERR_LOG SERVICE_OUT_LOG

# Resolve the configured environment file relative to the repository when
# a relative path is supplied. System-wide services pass an absolute path from
# the validated deployment configuration.
ENV_FILE="${ENTRY_ENV_FILE:-$REPO_DIR/.env}"
if [[ "$ENV_FILE" != /* ]]; then ENV_FILE="$REPO_DIR/$ENV_FILE"; fi
if [[ "${ENTRY_SYSTEM_WIDE:-}" == "1" ]]; then
  if [[ -z "${ENTRY_ENV_FILE:-}" || -L "$ENV_FILE" || ! -f "$ENV_FILE" ]]; then
    echo "Error: configured system-wide runtime environment file is missing or unsafe: $ENV_FILE" >&2
    exit 1
  fi
  for key in ENTRY_CONFIG_DATA_DIR ENTRY_CONFIG_HOST ENTRY_CONFIG_PORT ENTRY_CONFIG_NODE_ENV; do
    if [[ -z "${!key:-}" ]]; then
      echo "Error: system-wide service is missing $key from its generated unit." >&2
      exit 1
    fi
  done
  # Prevent values in the runtime file from disabling system-wide mode or
  # replacing deployment-owned settings supplied by the generated unit.
  readonly ENTRY_SYSTEM_WIDE ENTRY_ENV_FILE ENTRY_CONFIG_DATA_DIR ENTRY_CONFIG_HOST ENTRY_CONFIG_PORT ENTRY_CONFIG_NODE_ENV
fi

# Shared loader: inherited/service-manager variables beat the env file; the
# local runtime-mode file controls NODE_ENV only when no NODE_ENV was supplied.
# System-wide deployment settings are re-applied immediately below.
# shellcheck disable=SC1091
source "$SCRIPT_DIR/load-entry-environment.sh"
entry_load_environment "$REPO_DIR" "$ENV_FILE"

# The service manager's actual stdout/stderr routing is authoritative.
# Ignore logging metadata found only in .env: it cannot redirect this process.
if [[ -n "$SERVICE_LOG_MODE" ]]; then
  export ENTRY_LOG_MODE="$SERVICE_LOG_MODE"
  export ENTRY_LOG_MANAGER="$SERVICE_LOG_MANAGER"
  export ENTRY_LOG_SCOPE="$SERVICE_LOG_SCOPE"
  export ENTRY_LOG_UNIT="$SERVICE_LOG_UNIT"
  export ENTRY_ERR_LOG="$SERVICE_ERR_LOG"
  export ENTRY_OUT_LOG="$SERVICE_OUT_LOG"
else
  unset ENTRY_LOG_MODE ENTRY_LOG_MANAGER ENTRY_LOG_SCOPE ENTRY_LOG_UNIT ENTRY_ERR_LOG ENTRY_OUT_LOG
fi

# For system-wide services, deployment configuration is authoritative over
# copied/edited runtime environment values for the deployment-owned settings.
if [[ "${ENTRY_SYSTEM_WIDE:-}" == "1" ]]; then
  for key in ENTRY_CONFIG_DATA_DIR ENTRY_CONFIG_HOST ENTRY_CONFIG_PORT ENTRY_CONFIG_NODE_ENV; do
    if [[ -z "${!key:-}" ]]; then
      echo "Error: system-wide service is missing $key from its generated unit." >&2
      exit 1
    fi
  done
  export DATA_DIR="$ENTRY_CONFIG_DATA_DIR"
  export HOST="$ENTRY_CONFIG_HOST"
  export PORT="$ENTRY_CONFIG_PORT"
  export NODE_ENV="$ENTRY_CONFIG_NODE_ENV"
  # The development-only reset gate is never enabled for a system service,
  # even if a copied legacy environment file contains a stale opt-in.
  export ENTRY_ALLOW_DESTRUCTIVE_RESET=0
fi

# Allow explicit NODE_BIN override, otherwise resolve from PATH
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then
  echo "Error: Node.js (>= 22.5) not found in PATH." >&2
  echo "Install Node.js or set NODE_BIN=/path/to/node in $ENV_FILE." >&2
  exit 1
fi
NODE_BIN_DIR="$(cd -P "$(dirname "$NODE_BIN")" && pwd)"
PATH="$NODE_BIN_DIR:$PATH"
export NODE_BIN PATH

# Verify Node.js supports built-in node:sqlite (>= 22.5)
if ! "$NODE_BIN" -e "import('node:sqlite').catch(() => process.exit(1))" >/dev/null 2>&1; then
  NODE_VER="$("$NODE_BIN" -v 2>/dev/null || echo 'unknown')"
  echo "Error: Node.js $NODE_VER at $NODE_BIN does not support built-in node:sqlite (Node >= 22.5 required)." >&2
  exit 1
fi

if [[ ! -d "$REPO_DIR/node_modules" ]]; then
  echo "Error: Dependencies not installed in $REPO_DIR/node_modules." >&2
  echo "Run: npm --prefix \"$REPO_DIR\" ci --omit=dev" >&2
  exit 1
fi

export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-3000}"

find_port_pids() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -ti "tcp:${PORT}" -sTCP:LISTEN 2>/dev/null || true
  elif command -v fuser >/dev/null 2>&1; then
    fuser "${PORT}/tcp" 2>/dev/null | tr -s ' ' '\n' || true
  fi
}

stop_port_processes() {
  local pids
  pids="$(find_port_pids)"
  if [[ -z "$pids" ]]; then
    return 0
  fi
  echo "Stopping Entry process(es) on port $PORT (PID: $(echo "$pids" | tr '\n' ' '))..."
  # Send SIGTERM first for graceful SQLite shutdown
  for pid in $pids; do
    kill "$pid" 2>/dev/null || true
  done
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if [[ -z "$(find_port_pids)" ]]; then
      return 0
    fi
    sleep 0.5
  done
  # Fallback SIGKILL if still holding port
  pids="$(find_port_pids)"
  for pid in $pids; do
    kill -9 "$pid" 2>/dev/null || true
  done
}

OS_NAME="$(uname -s)"

if [[ "$ACTION" == "status" ]]; then
  pids="$(find_port_pids)"
  if [[ -n "$pids" ]]; then
    echo "Entry is running on http://localhost:$PORT (PID: $(echo "$pids" | tr '\n' ' '))"
    exit 0
  else
    echo "Entry is not running on port $PORT."
    exit 1
  fi
fi

if [[ "$ACTION" == "stop" ]]; then
  if [[ "$OS_NAME" == "Darwin" ]] && launchctl print "gui/$(id -u)/com.entry.bookkeeping" >/dev/null 2>&1; then
    launchctl bootout "gui/$(id -u)/com.entry.bookkeeping" 2>/dev/null || true
    echo "Stopped macOS LaunchAgent com.entry.bookkeeping."
    exit 0
  fi
  if [[ -z "$(find_port_pids)" ]]; then
    echo "Entry is not running on port $PORT."
    exit 0
  fi
  stop_port_processes
  echo "Entry stopped."
  exit 0
fi

if [[ "$ACTION" == "restart" ]]; then
  if [[ "$OS_NAME" == "Darwin" ]] && launchctl print "gui/$(id -u)/com.entry.bookkeeping" >/dev/null 2>&1; then
    launchctl kickstart -k "gui/$(id -u)/com.entry.bookkeeping"
    echo "Restarted macOS LaunchAgent com.entry.bookkeeping (http://localhost:$PORT)."
    exit 0
  elif [[ "$OS_NAME" == "Linux" ]] && command -v systemctl >/dev/null 2>&1; then
    if systemctl --user is-active --quiet entry.service 2>/dev/null; then
      systemctl --user restart entry.service
      echo "Restarted systemd user service entry.service (http://localhost:$PORT)."
      exit 0
    elif systemctl is-active --quiet entry.service 2>/dev/null; then
      systemctl restart entry.service
      echo "Restarted systemd system service entry.service (http://localhost:$PORT)."
      exit 0
    fi
  fi
  stop_port_processes
  echo "Starting Entry on http://localhost:$PORT..."
fi

# Catalog state is private to the trusted service UID. Do not inherit a permissive
# shell/service-manager umask: this applies to the DATA_DIR mkdir below and to
# every file/directory created by the Node process after exec.
umask 077

# Prepare the same persistent data root used by src/index.js and DEFAULT_DATA_DIR.
# System-wide data storage is provisioned separately before service activation.
if [[ -n "${DATA_DIR:-}" ]]; then
  mkdir -p "$DATA_DIR"
else
  mkdir -p "$REPO_DIR/src/data"
fi

cd "$REPO_DIR"
# Replace shell with Node so systemd/launchd SIGTERM reaches Node directly
exec "$NODE_BIN" "$REPO_DIR/src/index.js" "$@"
