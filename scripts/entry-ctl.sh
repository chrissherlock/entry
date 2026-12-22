#!/usr/bin/env bash
# Entry.ERP process control script (start | stop | restart | status | logs)
#
# Uses the installed macOS launchd LaunchAgent or Linux systemd user/system
# unit when present, and falls back to standalone PID-file management.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

LABEL="com.entry.bookkeeping"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
GUI_DOMAIN="gui/$(id -u)"
SERVICE_TARGET="${GUI_DOMAIN}/${LABEL}"
OS_NAME="$(uname -s)"

systemd_user_unit_loaded() {
  [[ "$(systemctl --user show entry.service --property=LoadState --value 2>/dev/null || true)" == "loaded" ]]
}

systemd_system_unit_loaded() {
  [[ "$(systemctl show entry.service --property=LoadState --value 2>/dev/null || true)" == "loaded" ]]
}

systemd_environment_value() {
  local environment="$1"
  local key="$2"
  if [[ "$environment" =~ (^|[[:space:]])${key}=([^[:space:]]+) ]]; then
    local value="${BASH_REMATCH[2]}"
    value="${value//\\x20/ }"
    printf '%s' "$value"
  fi
}

SYSTEMD_MODE=""
if [[ "$OS_NAME" == "Linux" ]] && command -v systemctl >/dev/null 2>&1; then
  if systemd_user_unit_loaded; then
    SYSTEMD_MODE="user"
  elif systemd_system_unit_loaded; then
    SYSTEMD_MODE="system"
  fi
fi

ACTION="${1:-}"
if [[ "$OS_NAME" == "Darwin" && -f "$PLIST" && ( "$ACTION" == "start" || "$ACTION" == "restart" || "$ACTION" == "status" ) ]]; then
  for key in HOST PORT NODE_ENV NODE_BIN DATA_DIR ENTRY_RELEASE_CHANNEL ENTRY_ALLOW_DESTRUCTIVE_RESET; do
    if value="$(/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:$key" "$PLIST" 2>/dev/null)"; then
      export "$key=$value"
    else
      unset "$key"
    fi
  done
  if PLIST_ENV_FILE="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:ENTRY_ENV_FILE' "$PLIST" 2>/dev/null)"; then
    ENTRY_ENV_FILE="$PLIST_ENV_FILE"
    export ENTRY_ENV_FILE
  fi
fi
if [[ "$ACTION" == "start" || "$ACTION" == "restart" || "$ACTION" == "status" ]]; then
  if [[ "$SYSTEMD_MODE" == "system" ]]; then
    SYSTEMD_ENVIRONMENT="$(systemctl show entry.service --property=Environment --value 2>/dev/null || true)"
    PORT="$(systemd_environment_value "$SYSTEMD_ENVIRONMENT" ENTRY_CONFIG_PORT)"
    if [[ -z "$PORT" ]]; then
      echo "Error: cannot read ENTRY_CONFIG_PORT from the installed systemd unit." >&2
      exit 1
    fi
  else
    if [[ "$SYSTEMD_MODE" == "user" ]]; then
      # A systemd user service receives the user-manager environment and its
      # own unit Environment= values, not the caller shell's private exports.
      unset HOST PORT NODE_ENV NODE_BIN DATA_DIR ENTRY_ENV_FILE ENTRY_RELEASE_CHANNEL ENTRY_ALLOW_DESTRUCTIVE_RESET
      MANAGER_ENVIRONMENT="$(systemctl --user show-environment 2>/dev/null || true)"
      while IFS= read -r assignment; do
        key="${assignment%%=*}"
        if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then export "$assignment"; fi
      done <<< "$MANAGER_ENVIRONMENT"
      UNIT_ENVIRONMENT="$(systemctl --user show entry.service --property=Environment --value 2>/dev/null || true)"
      for assignment in $UNIT_ENVIRONMENT; do
        key="${assignment%%=*}"
        if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
          value="${assignment#*=}"
          value="${value//\\x20/ }"
          export "$key=$value"
        fi
      done
    fi
    # shellcheck disable=SC1091
    source "$SCRIPT_DIR/load-entry-environment.sh"
    entry_load_environment "$REPO_DIR"
  fi
fi
PORT="${PORT:-3000}"
HEALTH_URL="http://127.0.0.1:${PORT}/livez"
PID_FILE="${REPO_DIR}/.entry.pid"
if [[ "$OS_NAME" == "Darwin" ]]; then
  LOG_DIR="${HOME}/Library/Logs"
else
  if [[ -n "${XDG_STATE_HOME:-}" && "$XDG_STATE_HOME" == /* ]]; then
    STATE_HOME="$XDG_STATE_HOME"
  else
    STATE_HOME="${HOME}/.local/state"
  fi
  LOG_DIR="${STATE_HOME}/entry/logs"
fi
OUT_LOG="${LOG_DIR}/entry.out.log"
ERR_LOG="${LOG_DIR}/entry.err.log"

apply_runtime_mode() {
  # The service reads .entry-runtime-mode itself. Clear stale mode values left
  # by older entry-ctl versions; explicit plist values still take precedence.
  if [[ "$(uname -s)" == "Darwin" ]] && command -v launchctl >/dev/null 2>&1; then
    launchctl unsetenv NODE_ENV 2>/dev/null || true
    launchctl unsetenv ENTRY_RELEASE_CHANNEL 2>/dev/null || true
    launchctl unsetenv ENTRY_ALLOW_DESTRUCTIVE_RESET 2>/dev/null || true
    if [[ -n "${HOST:-}" ]]; then launchctl setenv HOST "$HOST"; else launchctl unsetenv HOST 2>/dev/null || true; fi
    if [[ -n "${PORT:-}" ]]; then launchctl setenv PORT "$PORT"; else launchctl unsetenv PORT 2>/dev/null || true; fi
    if [[ -n "${DATA_DIR:-}" ]]; then launchctl setenv DATA_DIR "$DATA_DIR"; else launchctl unsetenv DATA_DIR 2>/dev/null || true; fi
    if [[ -n "${NODE_BIN:-}" ]]; then launchctl setenv NODE_BIN "$NODE_BIN"; else launchctl unsetenv NODE_BIN 2>/dev/null || true; fi
    if [[ -n "${ENTRY_ENV_FILE:-}" ]]; then launchctl setenv ENTRY_ENV_FILE "$ENTRY_ENV_FILE"; else launchctl unsetenv ENTRY_ENV_FILE 2>/dev/null || true; fi
  fi
}

is_macos_launchd() {
  [[ "$(uname -s)" == "Darwin" && -f "$PLIST" ]]
}

is_launchd_loaded() {
  launchctl print "$SERVICE_TARGET" >/dev/null 2>&1
}

get_running_pid() {
  if [[ -f "$PID_FILE" ]]; then
    local pid
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      echo "$pid"
      return 0
    fi
  fi
  pgrep -f "node.*${REPO_DIR}/src/index\.js" 2>/dev/null | head -n 1 || true
}

wait_for_health() {
  local tries=30
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then
      echo "Entry is up and healthy at http://localhost:${PORT}"
      return 0
    fi
    sleep 0.3
  done
  echo "Warning: Entry did not respond at ${HEALTH_URL} within 9 seconds. Check ${ERR_LOG}." >&2
  return 1
}

cmd_start() {
  if [[ "$SYSTEMD_MODE" == "user" ]]; then
    systemctl --user start entry.service
    wait_for_health
    return
  elif [[ "$SYSTEMD_MODE" == "system" ]]; then
    systemctl start entry.service
    wait_for_health
    return
  fi

  apply_runtime_mode
  if is_macos_launchd; then
    if is_launchd_loaded; then
      echo "Entry LaunchAgent (${LABEL}) is already loaded."
      launchctl kickstart "$SERVICE_TARGET" >/dev/null 2>&1 || true
    else
      echo "Starting Entry via launchd (${LABEL})..."
      launchctl bootstrap "$GUI_DOMAIN" "$PLIST"
    fi
    wait_for_health
    return
  fi

  local existing
  existing="$(get_running_pid)"
  if [[ -n "$existing" ]]; then
    echo "Entry is already running (PID ${existing})."
    return 0
  fi

  mkdir -p "$LOG_DIR"
  echo "Starting Entry in background (standalone mode)..."
  (
    cd "$REPO_DIR"
    ENTRY_LOG_MODE=file ENTRY_LOG_MANAGER=entry-ctl ENTRY_ERR_LOG="$ERR_LOG" ENTRY_OUT_LOG="$OUT_LOG" \
      nohup bash "$SCRIPT_DIR/run-entry.sh" >>"$OUT_LOG" 2>>"$ERR_LOG" </dev/null &
    echo $! >"$PID_FILE"
  )
  wait_for_health
}

cmd_stop() {
  if [[ "$SYSTEMD_MODE" == "user" ]]; then
    systemctl --user stop entry.service
    echo "Stopped user systemd unit entry.service."
    return
  elif [[ "$SYSTEMD_MODE" == "system" ]]; then
    systemctl stop entry.service
    echo "Stopped system-wide systemd unit entry.service."
    return
  fi

  if is_macos_launchd; then
    if is_launchd_loaded; then
      echo "Stopping Entry via launchd (${LABEL})..."
      launchctl bootout "$SERVICE_TARGET" 2>/dev/null || launchctl bootout "$GUI_DOMAIN" "$PLIST" 2>/dev/null || true
      sleep 0.5
      echo "Entry stopped."
    else
      echo "Entry LaunchAgent (${LABEL}) is not running."
    fi
    return 0
  fi

  local pid
  pid="$(get_running_pid)"
  if [[ -z "$pid" ]]; then
    rm -f "$PID_FILE"
    echo "Entry is not running."
    return 0
  fi

  echo "Stopping Entry (PID ${pid})..."
  kill -TERM "$pid" 2>/dev/null || true
  for ((i = 1; i <= 25; i++)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$PID_FILE"
      echo "Entry stopped."
      return 0
    fi
    sleep 0.2
  done

  echo "Force-killing Entry (PID ${pid})..."
  kill -KILL "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
  echo "Entry stopped."
}

cmd_restart() {
  if [[ "$SYSTEMD_MODE" == "user" ]]; then
    systemctl --user restart entry.service
    wait_for_health
    return
  elif [[ "$SYSTEMD_MODE" == "system" ]]; then
    systemctl restart entry.service
    wait_for_health
    return
  fi

  apply_runtime_mode
  if is_macos_launchd; then
    if is_launchd_loaded; then
      echo "Restarting Entry via launchd (${LABEL})..."
      launchctl kickstart -k "$SERVICE_TARGET"
    else
      echo "Bootstrapping Entry via launchd (${LABEL})..."
      launchctl bootstrap "$GUI_DOMAIN" "$PLIST"
    fi
    wait_for_health
    return
  fi

  cmd_stop
  cmd_start
}

cmd_status() {
  local mode="standalone"
  if [[ "$SYSTEMD_MODE" == "user" ]]; then
    mode="systemd user (entry.service)"
  elif [[ "$SYSTEMD_MODE" == "system" ]]; then
    mode="systemd system (entry.service)"
  elif is_macos_launchd; then
    mode="launchd (${LABEL})"
  fi
  local pid
  pid="$(get_running_pid)"

  local runtime_mode="${NODE_ENV:-production}"
  echo "Service: ${mode}"
  echo "Runtime: ${runtime_mode}"
  if [[ -n "$pid" ]]; then
    echo "PID:    ${pid}"
  else
    echo "PID:    not running"
  fi

  if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
    echo "Health: OK (${HEALTH_URL})"
  else
    echo "Health: DOWN (${HEALTH_URL})"
    return 1
  fi
}

systemd_user_unit_loaded() {
  [[ "$(systemctl --user show entry.service --property=LoadState --value 2>/dev/null || true)" == "loaded" ]]
}

systemd_system_unit_loaded() {
  [[ "$(systemctl show entry.service --property=LoadState --value 2>/dev/null || true)" == "loaded" ]]
}

cmd_logs() {
  if is_macos_launchd; then
    echo "Tailing launchd logs: $OUT_LOG and $ERR_LOG (Ctrl+C to exit)..."
    tail -n 40 -f "$OUT_LOG" "$ERR_LOG"
    return
  fi

  if command -v systemctl >/dev/null 2>&1 && systemd_user_unit_loaded; then
    if ! command -v journalctl >/dev/null 2>&1; then
      echo "journalctl is required to read the user systemd journal." >&2
      return 1
    fi
    echo "Following user systemd journal: entry.service (Ctrl+C to exit)..."
    journalctl --user -u entry.service -f
    return
  fi

  if command -v systemctl >/dev/null 2>&1 && systemd_system_unit_loaded; then
    if ! command -v journalctl >/dev/null 2>&1; then
      echo "journalctl is required to read the system systemd journal." >&2
      return 1
    fi
    echo "Following system systemd journal: entry.service (Ctrl+C to exit)..."
    journalctl -u entry.service -f
    return
  fi

  echo "Tailing standalone logs: $OUT_LOG and $ERR_LOG (Ctrl+C to exit)..."
  tail -n 40 -f "$OUT_LOG" "$ERR_LOG"
}

usage() {
  cat <<EOF
Usage: $(basename "$0") <start|stop|restart|status|logs>

Commands:
  start    Start Entry via launchd/systemd when installed, otherwise standalone
  stop     Gracefully stop Entry via its active service manager or PID
  restart  Restart Entry and wait until /livez responds healthy
  status   Show service mode, PID, and live health check
  logs     Follow launchd files, systemd journal or standalone log files
EOF
}

case "${1:-}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  status)  cmd_status ;;
  logs)    cmd_logs ;;
  *)       usage; exit 1 ;;
esac
