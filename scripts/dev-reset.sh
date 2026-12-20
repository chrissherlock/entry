#!/usr/bin/env bash
# Stop Entry before deleting SQLite files, then perform the guarded alpha reset.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
bash "$SCRIPT_DIR/entry-ctl.sh" stop
cd "$REPO_DIR"
node "$SCRIPT_DIR/reset-alpha-development.js" "$@"
