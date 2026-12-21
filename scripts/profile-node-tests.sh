#!/usr/bin/env bash
set -uo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
output_dir="${ENTRY_TEST_PROFILE_DIR:-.artifacts/unit-test-profile}"
concurrency="${ENTRY_TEST_PROFILE_CONCURRENCY:-8}"
if ! [[ "$concurrency" =~ ^[1-9][0-9]*$ ]]; then
  printf 'ENTRY_TEST_PROFILE_CONCURRENCY must be a positive integer.\n' >&2
  exit 2
fi
rm -rf "$output_dir"
mkdir -p "$output_dir"
events_file="$output_dir/events.jsonl"
start_ns="$(date +%s%N)"
node --test --test-skip-pattern='PDF text-layer extraction|Tesseract OCR' --test-concurrency="$concurrency" \
  --test-reporter=./scripts/node-test-profile-reporter.js >"$events_file"
test_status=$?
end_ns="$(date +%s%N)"
elapsed_ms=$(((end_ns - start_ns) / 1000000))
node scripts/summarize-test-profile.js "$events_file" "$output_dir" "$elapsed_ms" "$concurrency"
summary_status=$?
if [ "$summary_status" -ne 0 ]; then exit "$summary_status"; fi
exit "$test_status"
