#!/usr/bin/env bash
# Install, inspect, or uninstall the Entry startup service on macOS (launchd) or Linux (systemd).
#
# Usage:
#   ./scripts/install-service.sh              # Install & start user service (launchd on macOS, systemd --user on Linux)
#   sudo ./scripts/install-service.sh --system  # Install & start system-wide systemd service (Linux)
#   ./scripts/install-service.sh --dry-run    # Print rendered config without installing
#   ./scripts/install-service.sh --status     # Check service status
#   ./scripts/install-service.sh --restart    # Restart installed startup service
#   ./scripts/install-service.sh --uninstall  # Stop and remove startup service

set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -P "$SCRIPT_DIR/.." && pwd)"
OS_NAME="$(uname -s)"

MODE="install"
SYSTEM_WIDE="false"
DRY_RUN="false"

for arg in "$@"; do
  case "$arg" in
    --system) SYSTEM_WIDE="true" ;;
    --uninstall) MODE="uninstall" ;;
    --status) MODE="status" ;;
    --restart) MODE="restart" ;;
    --dry-run) DRY_RUN="true" ;;
    -h|--help)
      sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

escape_sed() {
  printf '%s' "$1" | sed 's/[&|]/\\&/g'
}

render_template() {
  local tpl="$1"
  local log_dir="$2"
  local svc_user="$3"
  local svc_group="$4"
  sed \
    -e "s|__REPO_DIR__|$(escape_sed "$REPO_DIR")|g" \
    -e "s|__LOG_DIR__|$(escape_sed "$log_dir")|g" \
    -e "s|__USER__|$(escape_sed "$svc_user")|g" \
    -e "s|__GROUP__|$(escape_sed "$svc_group")|g" \
    "$tpl"
}

if [[ "$OS_NAME" == "Darwin" ]]; then
  LABEL="com.entry.bookkeeping"
  PLIST_TPL="$REPO_DIR/deploy/launchd/$LABEL.plist"
  PLIST_DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
  LOG_DIR="$HOME/Library/Logs"
  DOMAIN="gui/$(id -u)"

  case "$MODE" in
    status)
      launchctl print "$DOMAIN/$LABEL"
      exit 0
      ;;
    restart)
      launchctl kickstart -k "$DOMAIN/$LABEL"
      echo "Restarted macOS LaunchAgent: $LABEL"
      exit 0
      ;;
    uninstall)
      launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
      rm -f "$PLIST_DEST"
      echo "Uninstalled macOS LaunchAgent: $PLIST_DEST"
      exit 0
      ;;
    install)
      if [[ "$DRY_RUN" == "true" ]]; then
        render_template "$PLIST_TPL" "$LOG_DIR" "$USER" "$(id -gn)"
        exit 0
      fi
      mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
      chmod +x "$REPO_DIR/scripts/start-entry.sh"
      render_template "$PLIST_TPL" "$LOG_DIR" "$USER" "$(id -gn)" > "$PLIST_DEST"
      plutil -lint "$PLIST_DEST" >/dev/null
      launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
      launchctl bootstrap "$DOMAIN" "$PLIST_DEST"
      launchctl kickstart -k "$DOMAIN/$LABEL"
      echo "Installed and started macOS LaunchAgent: $PLIST_DEST"
      echo "Logs: $LOG_DIR/entry.out.log and $LOG_DIR/entry.err.log"
      ;;
  esac

elif [[ "$OS_NAME" == "Linux" ]]; then
  if [[ "$SYSTEM_WIDE" == "true" ]]; then
    UNIT_TPL="$REPO_DIR/deploy/systemd/entry-system.service"
    UNIT_DEST="/etc/systemd/system/entry.service"
    SVC_USER="${SUDO_USER:-$USER}"
    SVC_GROUP="$(id -gn "$SVC_USER")"

    case "$MODE" in
      status)
        systemctl status entry.service --no-pager
        exit 0
        ;;
      restart)
        systemctl restart entry.service
        echo "Restarted system-wide systemd unit: entry.service"
        exit 0
        ;;
      uninstall)
        systemctl disable --now entry.service 2>/dev/null || true
        rm -f "$UNIT_DEST"
        systemctl daemon-reload
        echo "Uninstalled system-wide systemd unit: $UNIT_DEST"
        exit 0
        ;;
      install)
        if [[ "$DRY_RUN" == "true" ]]; then
          render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP"
          exit 0
        fi
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" > "$UNIT_DEST"
        systemctl daemon-reload
        systemctl enable --now entry.service
        echo "Installed and started system-wide systemd unit: $UNIT_DEST"
        echo "Logs: journalctl -u entry.service -f"
        ;;
    esac
  else
    UNIT_TPL="$REPO_DIR/deploy/systemd/entry.service"
    UNIT_DIR="$HOME/.config/systemd/user"
    UNIT_DEST="$UNIT_DIR/entry.service"

    case "$MODE" in
      status)
        systemctl --user status entry.service --no-pager
        exit 0
        ;;
      restart)
        systemctl --user restart entry.service
        echo "Restarted user systemd unit: entry.service"
        exit 0
        ;;
      uninstall)
        systemctl --user disable --now entry.service 2>/dev/null || true
        rm -f "$UNIT_DEST"
        systemctl --user daemon-reload
        echo "Uninstalled user systemd unit: $UNIT_DEST"
        exit 0
        ;;
      install)
        if [[ "$DRY_RUN" == "true" ]]; then
          render_template "$UNIT_TPL" "" "$USER" "$(id -gn)"
          exit 0
        fi
        mkdir -p "$UNIT_DIR"
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$USER" "$(id -gn)" > "$UNIT_DEST"
        systemctl --user daemon-reload
        systemctl --user enable --now entry.service
        echo "Installed and started user systemd unit: $UNIT_DEST"
        echo "Logs: journalctl --user -u entry.service -f"
        echo "Tip: run 'loginctl enable-linger $USER' so it starts at boot before login."
        ;;
    esac
  fi
else
  echo "Unsupported OS: $OS_NAME (expected Darwin or Linux)" >&2
  exit 1
fi
