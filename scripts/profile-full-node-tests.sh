#!/usr/bin/env bash
set -uo pipefail
repo_root="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
output_dir="\${ENTRY_TEST_PROFILE_DIR:-.artifacts/unit-test-profile}"
concurrency="\${ENTRY_TEST_PROFILE_CONCURRENCY:-8}"
if ! [[ "$concurrency" =~ ^[1-9][0-9]*$ ]]; then printf 'ENTRY_TEST_PROFILE_CONCURRENCY must be a positive integer.\n' >&2; exit 2; fi
rm -rf "$output_dir"; mkdir -p "$output_dir/cpu"
events_file="$output_dir/events.jsonl"
start_ns="$(date +%s%N)"
profile_options="--cpu-prof --cpu-prof-dir=$output_dir/cpu"
NODE_OPTIONS="\${NODE_OPTIONS:+$NODE_OPTIONS }$profile_options" \
  node --test --test-skip-pattern='local OCR engine' --test-concurrency="$concurrency" \
  --test-reporter=./scripts/node-test-profile-reporter.js >"$events_file"
test_status=$?
end_ns="$(date +%s%N)"
elapsed_ms=$(((end_ns - start_ns) / 1000000))
node scripts/summarize-test-profile.js "$events_file" "$output_dir" "$elapsed_ms" "$concurrency"
summary_status=$?
node scripts/render-test-profile-graphs.js "$output_dir"
graph_status=$?
profile_count="$(find "$output_dir/cpu" -type f -name '*.cpuprofile' | wc -l | tr -d ' ')"
printf '\nFull-suite CPU profiles captured: %s\n' "$profile_count"
if [ "$summary_status" -ne 0 ]; then exit "$summary_status"; fi
if [ "$graph_status" -ne 0 ]; then exit "$graph_status"; fi
exit "$test_status"
