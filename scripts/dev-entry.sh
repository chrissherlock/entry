#!/usr/bin/env bash
# Start Entry in Node watch mode using the same environment-file loader as the
# managed launcher. This command is an explicit development-mode opt-in.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck disable=SC1091
source "$SCRIPT_DIR/load-entry-environment.sh"
entry_load_environment "$REPO_DIR"

# `npm run dev` is an explicit development command, so it deliberately
# overrides NODE_ENV/runtime-mode values after loading the operator settings.
export NODE_ENV=development
export ENTRY_RELEASE_CHANNEL=alpha
export ENTRY_ALLOW_DESTRUCTIVE_RESET=1

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then
  echo "Error: Node.js (>= 22.5) not found; install Node.js or set NODE_BIN in the runtime environment file." >&2
  exit 1
fi
NODE_BIN_DIR="$(cd -P "$(dirname "$NODE_BIN")" && pwd)"
PATH="$NODE_BIN_DIR:$PATH"
export NODE_BIN PATH

if ! "$NODE_BIN" -e "import('node:sqlite').catch(() => process.exit(1))" >/dev/null 2>&1; then
  NODE_VER="$("$NODE_BIN" -v 2>/dev/null || echo 'unknown')"
  echo "Error: Node.js $NODE_VER at $NODE_BIN does not support built-in node:sqlite (Node >= 22.5 required)." >&2
  exit 1
fi

if [[ ! -d "$REPO_DIR/node_modules" ]]; then
  echo "Error: Dependencies not installed in $REPO_DIR/node_modules." >&2
  echo "Run: npm --prefix \"$REPO_DIR\" install" >&2
  exit 1
fi

cd "$REPO_DIR"
exec "$NODE_BIN" --watch "$REPO_DIR/src/index.js" "$@"
