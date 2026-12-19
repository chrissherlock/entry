#!/usr/bin/env bash
set -uo pipefail

# Run every test file in its own Node process. This distinguishes a file that
# leaves the event loop alive from a hang caused only by cross-file concurrency.
diagnostics_dir="$(mktemp -d)"
export DIAGNOSTICS_DIR="$diagnostics_dir"
trap 'rm -rf "$diagnostics_dir"' EXIT

find test -maxdepth 1 -type f -name '*.test.js' -print0 |
  xargs -0 -r -P 4 -n 1 bash -c '
    file="$1"
    log_file="$DIAGNOSTICS_DIR/$(basename "$file").log"
    timeout --signal=TERM --kill-after=5s 90s \
      node --test --test-reporter=spec "$file" >"$log_file" 2>&1
    result=$?

    if [ "$result" -eq 0 ]; then
      printf "PASS %s\n" "$file"
      exit 0
    fi

    if [ "$result" -eq 124 ] || [ "$result" -eq 137 ]; then
      printf "::error file=%s::Test file exceeded the 90-second diagnostic limit.\n" "$file"
    else
      printf "::error file=%s::Isolated test file exited with status %s.\n" "$file" "$result"
    fi
    cat "$log_file"
    exit 1
  ' _
