#!/usr/bin/env bash
# Install, inspect, or uninstall the Entry startup service on macOS (launchd) or Linux (systemd).
#
# Usage:
#   ./scripts/install-service.sh              # Install & start user service (launchd on macOS, systemd --user on Linux)
#   sudo ./scripts/install-service.sh --system --data-dir <path>  # System-wide service (Linux)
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
DATA_DIR_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --system) SYSTEM_WIDE="true"; shift ;;
    --data-dir)
      if [[ $# -lt 2 ]]; then echo "Error: --data-dir requires a path." >&2; exit 2; fi
      DATA_DIR_OVERRIDE="$2"; shift 2 ;;
    --uninstall) MODE="uninstall"; shift ;;
    --status) MODE="status"; shift ;;
    --restart) MODE="restart"; shift ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help)
      sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -n "$DATA_DIR_OVERRIDE" && "$SYSTEM_WIDE" != "true" ]]; then
  echo "Error: --data-dir is supported only with --system." >&2
  exit 2
fi

escape_sed() {
  printf '%s' "$1" | sed 's/[\\&|]/\\&/g'
}

escape_systemd_value() {
  # Encode systemd-sensitive path characters as C-style escapes.
  printf '%s' "$1" | sed -e 's,[\\],\\x5c,g' -e 's, ,\\x20,g' -e 's,",\\x22,g' -e 's,%,%%,g'
}

render_template() {
  local tpl="$1"
  local log_dir="$2"
  local svc_user="$3"
  local svc_group="$4"
  local app_exec="${5:-}"
  if [[ -z "$app_exec" ]]; then app_exec="$REPO_DIR/scripts/start-entry.sh"; fi
  local data_dir="${6:-}"
  local encoded_data_dir
  encoded_data_dir="$(escape_systemd_value "$data_dir")"
  sed \
    -e "s|__REPO_DIR__|$(escape_sed "$REPO_DIR")|g" \
    -e "s|__LOG_DIR__|$(escape_sed "$log_dir")|g" \
    -e "s|__USER__|$(escape_sed "$svc_user")|g" \
    -e "s|__GROUP__|$(escape_sed "$svc_group")|g" \
    -e "s|__APP_EXEC__|$(escape_sed "$app_exec")|g" \
    -e "s|__DATA_DIR__|$(escape_sed "$encoded_data_dir")|g" \
    "$tpl"
}

if [[ "$OS_NAME" == "Darwin" ]]; then
  LABEL="com.entry.bookkeeping"
  PLIST_TPL="$REPO_DIR/deploy/launchd/$LABEL.plist"
  PLIST_DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
  APP_BUNDLE="$HOME/Applications/Entry.app"
  APP_EXEC="$APP_BUNDLE/Contents/MacOS/Entry"
  LOG_DIR="$HOME/Library/Logs"
  DOMAIN="gui/$(id -u)"

  build_macos_app_wrapper() {
    mkdir -p "$APP_BUNDLE/Contents/MacOS"
    cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>$LABEL</string>
  <key>CFBundleName</key>
  <string>Entry</string>
  <key>CFBundleDisplayName</key>
  <string>Entry</string>
  <key>CFBundleExecutable</key>
  <string>Entry</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleVersion</key>
  <string>1.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF
    cat > "$APP_EXEC" <<EOF
#!/usr/bin/env bash
exec "$REPO_DIR/scripts/start-entry.sh"
EOF
    chmod +x "$APP_EXEC"
    if command -v codesign >/dev/null 2>&1; then
      codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
    fi
    # Register bundle with LaunchServices so Login Items displays "Entry" instead of "bash"
    /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_BUNDLE" >/dev/null 2>&1 || true
  }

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
      rm -rf "$APP_BUNDLE"
      echo "Uninstalled macOS LaunchAgent: $PLIST_DEST"
      exit 0
      ;;
    install)
      if [[ "$DRY_RUN" == "true" ]]; then
        render_template "$PLIST_TPL" "$LOG_DIR" "$USER" "$(id -gn)" "$APP_EXEC"
        exit 0
      fi
      mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
      chmod +x "$REPO_DIR/scripts/start-entry.sh"
      build_macos_app_wrapper
      render_template "$PLIST_TPL" "$LOG_DIR" "$USER" "$(id -gn)" "$APP_EXEC" > "$PLIST_DEST"
      plutil -lint "$PLIST_DEST" >/dev/null
      launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
      launchctl bootstrap "$DOMAIN" "$PLIST_DEST"
      launchctl kickstart -k "$DOMAIN/$LABEL"
      echo "Installed and started macOS LaunchAgent: $PLIST_DEST (App bundle: $APP_BUNDLE)"
      echo "Logs: $LOG_DIR/entry.out.log and $LOG_DIR/entry.err.log"
      ;;
  esac

elif [[ "$OS_NAME" == "Linux" ]]; then
  if [[ "$SYSTEM_WIDE" == "true" ]]; then
    UNIT_TPL="$REPO_DIR/deploy/systemd/entry-system.service"
    UNIT_DEST="/etc/systemd/system/entry.service"
    SVC_USER="${SUDO_USER:-$USER}"
    SVC_GROUP="$(id -gn "$SVC_USER")"

    if [[ "$MODE" == "install" ]]; then
      NODE_BIN="$(command -v node || true)"
      if [[ -z "$NODE_BIN" || ! -f "$REPO_DIR/scripts/resolve-data-dir.mjs" ]]; then
        echo "Error: Node.js and scripts/resolve-data-dir.mjs are required to resolve the system-wide data directory safely." >&2
        exit 1
      fi
      RESOLVE_ARGS=(--install-dir "$REPO_DIR" --environment-file "$REPO_DIR/.env" --system-wide)
      if [[ -n "$DATA_DIR_OVERRIDE" ]]; then RESOLVE_ARGS+=(--data-dir "$DATA_DIR_OVERRIDE"); fi
      SYSTEMD_DATA_DIR="$("$NODE_BIN" "$REPO_DIR/scripts/resolve-data-dir.mjs" "${RESOLVE_ARGS[@]}")"
    fi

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
          render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR"
          exit 0
        fi
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" > "$UNIT_DEST"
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
