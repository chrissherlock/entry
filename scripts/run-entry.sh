#!/usr/bin/env bash
# Load the repository's explicit runtime mode before starting the Node server.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MODE_FILE="$REPO_DIR/.entry-runtime-mode"
MODE="production"
if [[ -f "$MODE_FILE" ]]; then
  MODE="$(tr -d '[:space:]' < "$MODE_FILE")"
fi
case "$MODE" in
  development)
    export NODE_ENV=development
    export ENTRY_RELEASE_CHANNEL=alpha
    export ENTRY_ALLOW_DESTRUCTIVE_RESET=1
    ;;
  production)
    export NODE_ENV=production
    export ENTRY_ALLOW_DESTRUCTIVE_RESET=0
    export ENTRY_RELEASE_CHANNEL="${ENTRY_RELEASE_CHANNEL:-alpha}"
    ;;
  *)
    echo "Invalid .entry-runtime-mode value: $MODE (expected development or production)." >&2
    exit 1
    ;;
esac
cd "$REPO_DIR"
exec node src/index.js "$@"
