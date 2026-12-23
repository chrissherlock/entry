#!/usr/bin/env bash
set -euo pipefail

: "${DATA_DIR:?Playwright must provide DATA_DIR}"
: "${ENTRY_E2E_ARTIFACT_DIR:?Playwright must provide ENTRY_E2E_ARTIFACT_DIR}"

# Catalog bootstrap deliberately refuses to recursively create unverified
# ancestors. Prepare only the disposable Playwright parent directory here;
# Entry remains responsible for creating and auditing the DATA_DIR leaf.
data_parent="$(dirname "$DATA_DIR")"
mkdir -m 700 -p "$data_parent"
mkdir -p "$ENTRY_E2E_ARTIFACT_DIR"
log_file="$ENTRY_E2E_ARTIFACT_DIR/entry-server.log"

node src/index.js >>"$log_file" 2>&1 &
server_pid=$!

stop_server() {
  if kill -0 "$server_pid" 2>/dev/null; then
    kill -TERM "$server_pid" 2>/dev/null || true
    wait "$server_pid" || true
  fi
}
trap stop_server EXIT INT TERM

wait "$server_pid"
