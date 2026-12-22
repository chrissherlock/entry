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
DATA_DIR_OVERRIDE_SET="false"
DEPLOYMENT_CONFIG="${ENTRY_DEPLOYMENT_CONFIG:-/etc/entry/entry.json}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --system) SYSTEM_WIDE="true"; shift ;;
    --data-dir)
      if [[ $# -lt 2 ]]; then echo "Error: --data-dir requires a path." >&2; exit 2; fi
      DATA_DIR_OVERRIDE="$2"; DATA_DIR_OVERRIDE_SET="true"; shift 2 ;;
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

if [[ "$DATA_DIR_OVERRIDE_SET" == "true" && "$SYSTEM_WIDE" != "true" ]]; then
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
  local env_file="${7:-}"
  local host="${8:-127.0.0.1}"
  local port="${9:-3000}"
  local node_env="${10:-production}"
  local encoded_repo_dir="$REPO_DIR"
  local encoded_app_exec="$app_exec"
  if [[ "$OS_NAME" == "Linux" ]]; then
    encoded_repo_dir="$(escape_systemd_value "$REPO_DIR")"
    encoded_app_exec="$(escape_systemd_value "$app_exec")"
  fi
  local encoded_data_dir
  encoded_data_dir="$(escape_systemd_value "$data_dir")"
  local encoded_env_file="$(escape_systemd_value "$env_file")"
  local encoded_host="$(escape_systemd_value "$host")"
  local encoded_port="$(escape_systemd_value "$port")"
  local encoded_node_env="$(escape_systemd_value "$node_env")"
  sed \
    -e "s|__REPO_DIR__|$(escape_sed "$encoded_repo_dir")|g" \
    -e "s|__LOG_DIR__|$(escape_sed "$log_dir")|g" \
    -e "s|__USER__|$(escape_sed "$svc_user")|g" \
    -e "s|__GROUP__|$(escape_sed "$svc_group")|g" \
    -e "s|__APP_EXEC__|$(escape_sed "$encoded_app_exec")|g" \
    -e "s|__DATA_DIR__|$(escape_sed "$encoded_data_dir")|g" \
    -e "s|__ENV_FILE__|$(escape_sed "$encoded_env_file")|g" \
    -e "s|__HOST__|$(escape_sed "$encoded_host")|g" \
    -e "s|__PORT__|$(escape_sed "$encoded_port")|g" \
    -e "s|__NODE_ENV__|$(escape_sed "$encoded_node_env")|g" \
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
      if [[ -n "$NODE_BIN" ]] && "$NODE_BIN" -e 'process.exit(process.argv[1].includes(String.fromCharCode(92)) ? 0 : 1)' "$REPO_DIR"; then
        echo "Error: the installation root cannot contain backslashes because Node.js ESM cannot load scripts from such file URLs." >&2
        exit 1
      fi
      CONFIG_READER="$REPO_DIR/scripts/read-deployment-config.mjs"
      if [[ -z "$NODE_BIN" || ! -f "$CONFIG_READER" ]]; then
        echo "Error: Node.js and the shared deployment config reader are required for system-wide service installation." >&2
        exit 1
      fi
      if [[ ! "$DEPLOYMENT_CONFIG" = /* ]]; then
        echo "Error: deployment config path must be absolute: $DEPLOYMENT_CONFIG" >&2
        exit 1
      fi
      CONFIG_READ_ARGS=(--file "$DEPLOYMENT_CONFIG")
      # A dry-run may inspect a protected temporary fixture; actual activation
      # requires root and the canonical root-owned system configuration.
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ "$EUID" -ne 0 ]]; then
          echo "Error: system-wide service installation requires root privileges." >&2
          exit 1
        fi
        CONFIG_READ_ARGS+=(--require-root-owner)
      fi
      if ! CONFIG_JSON="$("$NODE_BIN" "$CONFIG_READER" "${CONFIG_READ_ARGS[@]}")"; then
        echo "Error: invalid or unsafe deployment configuration; refusing service generation." >&2
        exit 1
      fi
      config_value() {
        printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e '
          let source = "";
          process.stdin.on("data", (chunk) => source += chunk).on("end", () => {
            const config = JSON.parse(source);
            const [section, key] = process.argv.slice(1);
            const value = config[section][key];
            process.stdout.write(String(value));
          });
        ' "$1" "$2"
      }
      CONFIG_ROOT="$(config_value installation root)"
      if [[ ! -d "$CONFIG_ROOT" ]]; then
        echo "Error: configured installation root does not exist: $CONFIG_ROOT" >&2
        exit 1
      fi
      CONFIG_ROOT_REAL="$(cd -P "$CONFIG_ROOT" && pwd)"
      if [[ "$CONFIG_ROOT_REAL" != "$REPO_DIR" ]]; then
        echo "Error: deployment config installation.root does not match this checkout ($REPO_DIR)." >&2
        exit 1
      fi
      SVC_USER="$(config_value service user)"
      SVC_GROUP="$(config_value service group)"
      SYSTEMD_DATA_DIR="$(config_value storage dataDirectory)"
      SYSTEMD_ENV_FILE="$(config_value storage environmentFile)"
      SYSTEMD_HOST="$(config_value runtime host)"
      SYSTEMD_PORT="$(config_value runtime port)"
      SYSTEMD_NODE_ENV="$(config_value runtime nodeEnvironment)"
      if [[ "$DATA_DIR_OVERRIDE_SET" == "true" ]]; then
        REQUESTED_DATA_DIR="$("$NODE_BIN" -e 'const path=require("node:path");process.stdout.write(path.resolve(process.argv[1],process.argv[2]))' "$REPO_DIR" "$DATA_DIR_OVERRIDE")"
        if [[ "$REQUESTED_DATA_DIR" != "$SYSTEMD_DATA_DIR" ]]; then
          echo "Error: --data-dir must match the persisted deployment config. Use the verified data migration workflow to change storage." >&2
          exit 1
        fi
      fi
      if [[ "$SVC_USER" == "root" || "$SVC_GROUP" == "root" ]]; then
        echo "Error: system-wide Entry must run under a dedicated non-root service identity and group." >&2
        exit 1
      fi
      if ! id "$SVC_USER" >/dev/null 2>&1 || ! getent group "$SVC_GROUP" >/dev/null 2>&1; then
        echo "Error: configured service user/group do not exist." >&2
        exit 1
      fi
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ -L "$SYSTEMD_ENV_FILE" || ! -f "$SYSTEMD_ENV_FILE" ]]; then
          echo "Error: configured runtime environment file is missing or is not a regular file: $SYSTEMD_ENV_FILE" >&2
          exit 1
        fi
        if ! "$NODE_BIN" --input-type=module - "$SYSTEMD_ENV_FILE" "$SVC_GROUP" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const file = process.argv[2];
const groupName = process.argv[3];
const group = execFileSync('getent', ['group', groupName], { encoding: 'utf8' }).trim().split(':');
const groupId = Number(group[2]);
const fileStat = fs.lstatSync(file);
if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.uid !== 0
    || fileStat.gid !== groupId || (fileStat.mode & 0o022) !== 0
    || (fileStat.mode & 0o007) !== 0 || (fileStat.mode & 0o040) === 0) {
  console.error('Runtime environment file must be a root-owned, service-group-readable, non-writable regular file with no other-user access.');
  process.exit(1);
}
let directory = path.dirname(file);
while (true) {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) {
    console.error('Runtime environment parent directories must be root-owned real directories and not group/other-writable.');
    process.exit(1);
  }
  const parent = path.dirname(directory);
  if (parent === directory) break;
  directory = parent;
}
NODE
        then
          echo "Error: configured runtime environment file has unsafe ownership or permissions." >&2
          exit 1
        fi
        if command -v runuser >/dev/null 2>&1; then
          if ! runuser -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        elif command -v sudo >/dev/null 2>&1; then
          if ! sudo -n -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        else
          echo "Error: cannot verify runtime environment file access for the configured service user." >&2
          exit 1
        fi
      fi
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
          render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV"
          exit 0
        fi
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV" > "$UNIT_DEST"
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
\\\\'* ]]; then
        echo "Error: the installation root cannot contain backslashes because Node.js ESM cannot load scripts from such file URLs." >&2
        exit 1
      fi
      NODE_BIN="$(command -v node || true)"
      CONFIG_READER="$REPO_DIR/scripts/read-deployment-config.mjs"
      if [[ -z "$NODE_BIN" || ! -f "$CONFIG_READER" ]]; then
        echo "Error: Node.js and the shared deployment config reader are required for system-wide service installation." >&2
        exit 1
      fi
      if [[ ! "$DEPLOYMENT_CONFIG" = /* ]]; then
        echo "Error: deployment config path must be absolute: $DEPLOYMENT_CONFIG" >&2
        exit 1
      fi
      CONFIG_READ_ARGS=(--file "$DEPLOYMENT_CONFIG")
      # A dry-run may inspect a protected temporary fixture; actual activation
      # requires root and the canonical root-owned system configuration.
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ "$EUID" -ne 0 ]]; then
          echo "Error: system-wide service installation requires root privileges." >&2
          exit 1
        fi
        CONFIG_READ_ARGS+=(--require-root-owner)
      fi
      if ! CONFIG_JSON="$("$NODE_BIN" "$CONFIG_READER" "${CONFIG_READ_ARGS[@]}")"; then
        echo "Error: invalid or unsafe deployment configuration; refusing service generation." >&2
        exit 1
      fi
      config_value() {
        printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e '
          let source = "";
          process.stdin.on("data", (chunk) => source += chunk).on("end", () => {
            const config = JSON.parse(source);
            const [section, key] = process.argv.slice(1);
            const value = config[section][key];
            process.stdout.write(String(value));
          });
        ' "$1" "$2"
      }
      CONFIG_ROOT="$(config_value installation root)"
      if [[ ! -d "$CONFIG_ROOT" ]]; then
        echo "Error: configured installation root does not exist: $CONFIG_ROOT" >&2
        exit 1
      fi
      CONFIG_ROOT_REAL="$(cd -P "$CONFIG_ROOT" && pwd)"
      if [[ "$CONFIG_ROOT_REAL" != "$REPO_DIR" ]]; then
        echo "Error: deployment config installation.root does not match this checkout ($REPO_DIR)." >&2
        exit 1
      fi
      SVC_USER="$(config_value service user)"
      SVC_GROUP="$(config_value service group)"
      SYSTEMD_DATA_DIR="$(config_value storage dataDirectory)"
      SYSTEMD_ENV_FILE="$(config_value storage environmentFile)"
      SYSTEMD_HOST="$(config_value runtime host)"
      SYSTEMD_PORT="$(config_value runtime port)"
      SYSTEMD_NODE_ENV="$(config_value runtime nodeEnvironment)"
      if [[ "$DATA_DIR_OVERRIDE_SET" == "true" ]]; then
        REQUESTED_DATA_DIR="$("$NODE_BIN" -e 'const path=require("node:path");process.stdout.write(path.resolve(process.argv[1],process.argv[2]))' "$REPO_DIR" "$DATA_DIR_OVERRIDE")"
        if [[ "$REQUESTED_DATA_DIR" != "$SYSTEMD_DATA_DIR" ]]; then
          echo "Error: --data-dir must match the persisted deployment config. Use the verified data migration workflow to change storage." >&2
          exit 1
        fi
      fi
      if [[ "$SVC_USER" == "root" || "$SVC_GROUP" == "root" ]]; then
        echo "Error: system-wide Entry must run under a dedicated non-root service identity and group." >&2
        exit 1
      fi
      if ! id "$SVC_USER" >/dev/null 2>&1 || ! getent group "$SVC_GROUP" >/dev/null 2>&1; then
        echo "Error: configured service user/group do not exist." >&2
        exit 1
      fi
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ -L "$SYSTEMD_ENV_FILE" || ! -f "$SYSTEMD_ENV_FILE" ]]; then
          echo "Error: configured runtime environment file is missing or is not a regular file: $SYSTEMD_ENV_FILE" >&2
          exit 1
        fi
        if ! "$NODE_BIN" --input-type=module - "$SYSTEMD_ENV_FILE" "$SVC_GROUP" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const file = process.argv[2];
const groupName = process.argv[3];
const group = execFileSync('getent', ['group', groupName], { encoding: 'utf8' }).trim().split(':');
const groupId = Number(group[2]);
const fileStat = fs.lstatSync(file);
if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.uid !== 0
    || fileStat.gid !== groupId || (fileStat.mode & 0o022) !== 0
    || (fileStat.mode & 0o007) !== 0 || (fileStat.mode & 0o040) === 0) {
  console.error('Runtime environment file must be a root-owned, service-group-readable, non-writable regular file with no other-user access.');
  process.exit(1);
}
let directory = path.dirname(file);
while (true) {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) {
    console.error('Runtime environment parent directories must be root-owned real directories and not group/other-writable.');
    process.exit(1);
  }
  const parent = path.dirname(directory);
  if (parent === directory) break;
  directory = parent;
}
NODE
        then
          echo "Error: configured runtime environment file has unsafe ownership or permissions." >&2
          exit 1
        fi
        if command -v runuser >/dev/null 2>&1; then
          if ! runuser -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        elif command -v sudo >/dev/null 2>&1; then
          if ! sudo -n -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        else
          echo "Error: cannot verify runtime environment file access for the configured service user." >&2
          exit 1
        fi
      fi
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
          render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV"
          exit 0
        fi
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV" > "$UNIT_DEST"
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
\\'* ]]; then
        echo "Error: the installation root cannot contain backslashes because Node.js ESM cannot load scripts from such file URLs." >&2
        exit 1
      fi
      CONFIG_READER="$REPO_DIR/scripts/read-deployment-config.mjs"
      if [[ -z "$NODE_BIN" || ! -f "$CONFIG_READER" ]]; then
        echo "Error: Node.js and the shared deployment config reader are required for system-wide service installation." >&2
        exit 1
      fi
      if [[ ! "$DEPLOYMENT_CONFIG" = /* ]]; then
        echo "Error: deployment config path must be absolute: $DEPLOYMENT_CONFIG" >&2
        exit 1
      fi
      CONFIG_READ_ARGS=(--file "$DEPLOYMENT_CONFIG")
      # A dry-run may inspect a protected temporary fixture; actual activation
      # requires root and the canonical root-owned system configuration.
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ "$EUID" -ne 0 ]]; then
          echo "Error: system-wide service installation requires root privileges." >&2
          exit 1
        fi
        CONFIG_READ_ARGS+=(--require-root-owner)
      fi
      if ! CONFIG_JSON="$("$NODE_BIN" "$CONFIG_READER" "${CONFIG_READ_ARGS[@]}")"; then
        echo "Error: invalid or unsafe deployment configuration; refusing service generation." >&2
        exit 1
      fi
      config_value() {
        printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e '
          let source = "";
          process.stdin.on("data", (chunk) => source += chunk).on("end", () => {
            const config = JSON.parse(source);
            const [section, key] = process.argv.slice(1);
            const value = config[section][key];
            process.stdout.write(String(value));
          });
        ' "$1" "$2"
      }
      CONFIG_ROOT="$(config_value installation root)"
      if [[ ! -d "$CONFIG_ROOT" ]]; then
        echo "Error: configured installation root does not exist: $CONFIG_ROOT" >&2
        exit 1
      fi
      CONFIG_ROOT_REAL="$(cd -P "$CONFIG_ROOT" && pwd)"
      if [[ "$CONFIG_ROOT_REAL" != "$REPO_DIR" ]]; then
        echo "Error: deployment config installation.root does not match this checkout ($REPO_DIR)." >&2
        exit 1
      fi
      SVC_USER="$(config_value service user)"
      SVC_GROUP="$(config_value service group)"
      SYSTEMD_DATA_DIR="$(config_value storage dataDirectory)"
      SYSTEMD_ENV_FILE="$(config_value storage environmentFile)"
      SYSTEMD_HOST="$(config_value runtime host)"
      SYSTEMD_PORT="$(config_value runtime port)"
      SYSTEMD_NODE_ENV="$(config_value runtime nodeEnvironment)"
      if [[ "$DATA_DIR_OVERRIDE_SET" == "true" ]]; then
        REQUESTED_DATA_DIR="$("$NODE_BIN" -e 'const path=require("node:path");process.stdout.write(path.resolve(process.argv[1],process.argv[2]))' "$REPO_DIR" "$DATA_DIR_OVERRIDE")"
        if [[ "$REQUESTED_DATA_DIR" != "$SYSTEMD_DATA_DIR" ]]; then
          echo "Error: --data-dir must match the persisted deployment config. Use the verified data migration workflow to change storage." >&2
          exit 1
        fi
      fi
      if [[ "$SVC_USER" == "root" || "$SVC_GROUP" == "root" ]]; then
        echo "Error: system-wide Entry must run under a dedicated non-root service identity and group." >&2
        exit 1
      fi
      if ! id "$SVC_USER" >/dev/null 2>&1 || ! getent group "$SVC_GROUP" >/dev/null 2>&1; then
        echo "Error: configured service user/group do not exist." >&2
        exit 1
      fi
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ -L "$SYSTEMD_ENV_FILE" || ! -f "$SYSTEMD_ENV_FILE" ]]; then
          echo "Error: configured runtime environment file is missing or is not a regular file: $SYSTEMD_ENV_FILE" >&2
          exit 1
        fi
        if ! "$NODE_BIN" --input-type=module - "$SYSTEMD_ENV_FILE" "$SVC_GROUP" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const file = process.argv[2];
const groupName = process.argv[3];
const group = execFileSync('getent', ['group', groupName], { encoding: 'utf8' }).trim().split(':');
const groupId = Number(group[2]);
const fileStat = fs.lstatSync(file);
if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.uid !== 0
    || fileStat.gid !== groupId || (fileStat.mode & 0o022) !== 0
    || (fileStat.mode & 0o007) !== 0 || (fileStat.mode & 0o040) === 0) {
  console.error('Runtime environment file must be a root-owned, service-group-readable, non-writable regular file with no other-user access.');
  process.exit(1);
}
let directory = path.dirname(file);
while (true) {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) {
    console.error('Runtime environment parent directories must be root-owned real directories and not group/other-writable.');
    process.exit(1);
  }
  const parent = path.dirname(directory);
  if (parent === directory) break;
  directory = parent;
}
NODE
        then
          echo "Error: configured runtime environment file has unsafe ownership or permissions." >&2
          exit 1
        fi
        if command -v runuser >/dev/null 2>&1; then
          if ! runuser -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        elif command -v sudo >/dev/null 2>&1; then
          if ! sudo -n -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        else
          echo "Error: cannot verify runtime environment file access for the configured service user." >&2
          exit 1
        fi
      fi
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
          render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV"
          exit 0
        fi
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV" > "$UNIT_DEST"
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
\\\\'* ]]; then
        echo "Error: the installation root cannot contain backslashes because Node.js ESM cannot load scripts from such file URLs." >&2
        exit 1
      fi
      NODE_BIN="$(command -v node || true)"
      CONFIG_READER="$REPO_DIR/scripts/read-deployment-config.mjs"
      if [[ -z "$NODE_BIN" || ! -f "$CONFIG_READER" ]]; then
        echo "Error: Node.js and the shared deployment config reader are required for system-wide service installation." >&2
        exit 1
      fi
      if [[ ! "$DEPLOYMENT_CONFIG" = /* ]]; then
        echo "Error: deployment config path must be absolute: $DEPLOYMENT_CONFIG" >&2
        exit 1
      fi
      CONFIG_READ_ARGS=(--file "$DEPLOYMENT_CONFIG")
      # A dry-run may inspect a protected temporary fixture; actual activation
      # requires root and the canonical root-owned system configuration.
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ "$EUID" -ne 0 ]]; then
          echo "Error: system-wide service installation requires root privileges." >&2
          exit 1
        fi
        CONFIG_READ_ARGS+=(--require-root-owner)
      fi
      if ! CONFIG_JSON="$("$NODE_BIN" "$CONFIG_READER" "${CONFIG_READ_ARGS[@]}")"; then
        echo "Error: invalid or unsafe deployment configuration; refusing service generation." >&2
        exit 1
      fi
      config_value() {
        printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e '
          let source = "";
          process.stdin.on("data", (chunk) => source += chunk).on("end", () => {
            const config = JSON.parse(source);
            const [section, key] = process.argv.slice(1);
            const value = config[section][key];
            process.stdout.write(String(value));
          });
        ' "$1" "$2"
      }
      CONFIG_ROOT="$(config_value installation root)"
      if [[ ! -d "$CONFIG_ROOT" ]]; then
        echo "Error: configured installation root does not exist: $CONFIG_ROOT" >&2
        exit 1
      fi
      CONFIG_ROOT_REAL="$(cd -P "$CONFIG_ROOT" && pwd)"
      if [[ "$CONFIG_ROOT_REAL" != "$REPO_DIR" ]]; then
        echo "Error: deployment config installation.root does not match this checkout ($REPO_DIR)." >&2
        exit 1
      fi
      SVC_USER="$(config_value service user)"
      SVC_GROUP="$(config_value service group)"
      SYSTEMD_DATA_DIR="$(config_value storage dataDirectory)"
      SYSTEMD_ENV_FILE="$(config_value storage environmentFile)"
      SYSTEMD_HOST="$(config_value runtime host)"
      SYSTEMD_PORT="$(config_value runtime port)"
      SYSTEMD_NODE_ENV="$(config_value runtime nodeEnvironment)"
      if [[ "$DATA_DIR_OVERRIDE_SET" == "true" ]]; then
        REQUESTED_DATA_DIR="$("$NODE_BIN" -e 'const path=require("node:path");process.stdout.write(path.resolve(process.argv[1],process.argv[2]))' "$REPO_DIR" "$DATA_DIR_OVERRIDE")"
        if [[ "$REQUESTED_DATA_DIR" != "$SYSTEMD_DATA_DIR" ]]; then
          echo "Error: --data-dir must match the persisted deployment config. Use the verified data migration workflow to change storage." >&2
          exit 1
        fi
      fi
      if [[ "$SVC_USER" == "root" || "$SVC_GROUP" == "root" ]]; then
        echo "Error: system-wide Entry must run under a dedicated non-root service identity and group." >&2
        exit 1
      fi
      if ! id "$SVC_USER" >/dev/null 2>&1 || ! getent group "$SVC_GROUP" >/dev/null 2>&1; then
        echo "Error: configured service user/group do not exist." >&2
        exit 1
      fi
      if [[ "$DRY_RUN" != "true" ]]; then
        if [[ -L "$SYSTEMD_ENV_FILE" || ! -f "$SYSTEMD_ENV_FILE" ]]; then
          echo "Error: configured runtime environment file is missing or is not a regular file: $SYSTEMD_ENV_FILE" >&2
          exit 1
        fi
        if ! "$NODE_BIN" --input-type=module - "$SYSTEMD_ENV_FILE" "$SVC_GROUP" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const file = process.argv[2];
const groupName = process.argv[3];
const group = execFileSync('getent', ['group', groupName], { encoding: 'utf8' }).trim().split(':');
const groupId = Number(group[2]);
const fileStat = fs.lstatSync(file);
if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.uid !== 0
    || fileStat.gid !== groupId || (fileStat.mode & 0o022) !== 0
    || (fileStat.mode & 0o007) !== 0 || (fileStat.mode & 0o040) === 0) {
  console.error('Runtime environment file must be a root-owned, service-group-readable, non-writable regular file with no other-user access.');
  process.exit(1);
}
let directory = path.dirname(file);
while (true) {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) {
    console.error('Runtime environment parent directories must be root-owned real directories and not group/other-writable.');
    process.exit(1);
  }
  const parent = path.dirname(directory);
  if (parent === directory) break;
  directory = parent;
}
NODE
        then
          echo "Error: configured runtime environment file has unsafe ownership or permissions." >&2
          exit 1
        fi
        if command -v runuser >/dev/null 2>&1; then
          if ! runuser -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        elif command -v sudo >/dev/null 2>&1; then
          if ! sudo -n -u "$SVC_USER" -- test -r "$SYSTEMD_ENV_FILE"; then
            echo "Error: configured service user cannot read runtime environment file: $SYSTEMD_ENV_FILE" >&2
            exit 1
          fi
        else
          echo "Error: cannot verify runtime environment file access for the configured service user." >&2
          exit 1
        fi
      fi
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
          render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV"
          exit 0
        fi
        chmod +x "$REPO_DIR/scripts/start-entry.sh"
        render_template "$UNIT_TPL" "" "$SVC_USER" "$SVC_GROUP" "" "$SYSTEMD_DATA_DIR" "$SYSTEMD_ENV_FILE" "$SYSTEMD_HOST" "$SYSTEMD_PORT" "$SYSTEMD_NODE_ENV" > "$UNIT_DEST"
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
