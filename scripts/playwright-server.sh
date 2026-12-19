#!/usr/bin/env bash
set -euo pipefail

: "${ENTRY_E2E_ARTIFACT_DIR:?Playwright must provide ENTRY_E2E_ARTIFACT_DIR}"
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
