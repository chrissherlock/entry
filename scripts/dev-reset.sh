#!/usr/bin/env bash
# Stop Entry before deleting SQLite files, then perform the guarded alpha reset.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MODE="production"
MODE_FILE="$REPO_DIR/.entry-runtime-mode"
[[ -f "$MODE_FILE" ]] && MODE="$(tr -d '[:space:]' < "$MODE_FILE")"
case "$MODE" in
  development) export NODE_ENV=development ENTRY_RELEASE_CHANNEL=alpha ENTRY_ALLOW_DESTRUCTIVE_RESET=1 ;;
  production)
    echo "Refusing database reset: Entry is not in development mode." >&2
    exit 1
    ;;
  *) echo "Invalid runtime mode: $MODE" >&2; exit 1 ;;
esac
# Do not stop a production/non-development service for a reset that will be refused.
bash "$SCRIPT_DIR/entry-ctl.sh" stop
cd "$REPO_DIR"
node "$SCRIPT_DIR/reset-alpha-development.js" "$@"
