#!/usr/bin/env bash
set -uo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
output_dir="${ENTRY_TEST_PROFILE_DIR:-.artifacts/unit-test-profile}"
test_file="${ENTRY_TEST_PROFILE_TEST_FILE:-}"
concurrency="${ENTRY_TEST_PROFILE_CONCURRENCY:-8}"
if [[ -n "$test_file" && -z "${ENTRY_TEST_PROFILE_CONCURRENCY:-}" ]]; then concurrency=1; fi
if ! [[ "$concurrency" =~ ^[1-9][0-9]*$ ]]; then printf "ENTRY_TEST_PROFILE_CONCURRENCY must be a positive integer.\n" >&2; exit 2; fi
rm -rf "$output_dir"; mkdir -p "$output_dir/cpu"
process_map="$output_dir/process-map.jsonl"
: > "$process_map"
events_file="$output_dir/events.jsonl"
start_ns="$(date +%s%N)"
profile_options="--require=$repo_root/scripts/profile-process-map.cjs"
cpu_profile="${ENTRY_TEST_PROFILE_CPU_PROF:-1}"
if [[ "$cpu_profile" != "0" && "$cpu_profile" != "1" ]]; then
  printf "ENTRY_TEST_PROFILE_CPU_PROF must be 0 or 1.\\n" >&2
  exit 2
fi
if [[ "$cpu_profile" == "1" ]]; then
  profile_options="$profile_options --cpu-prof --cpu-prof-dir=$output_dir/cpu"
fi
if [[ -n "$test_file" ]]; then
  if [[ ! -f "$test_file" || "$test_file" != test/* ]]; then
    printf "ENTRY_TEST_PROFILE_TEST_FILE must name an existing test file under test/: %s\\n" "$test_file" >&2
    exit 2
  fi
  test_command=(node --test --test-concurrency="$concurrency" --test-reporter=./scripts/node-test-profile-reporter.js "$test_file")
else
  test_command=(node --test --test-skip-pattern='PDF text-layer extraction|Tesseract OCR' --test-concurrency="$concurrency" --test-reporter=./scripts/node-test-profile-reporter.js)
fi
ENTRY_SCHEMA_MIGRATION_TIMINGS=1 \
ENTRY_SCHEMA_MIGRATION_TIMING_FILE="$output_dir/schema-migration-timings.jsonl" \
ENTRY_TEST_PROFILE_PROCESS_MAP="$process_map" NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }$profile_options" \
  "${test_command[@]}" >"$events_file"
test_status=$?
end_ns="$(date +%s%N)"
elapsed_ms=$(((end_ns - start_ns) / 1000000))
node scripts/summarize-test-profile.js "$events_file" "$output_dir" "$elapsed_ms" "$concurrency"
summary_status=$?
node scripts/render-test-profile-graphs.js "$output_dir"
graph_status=$?
if [[ "$cpu_profile" == "1" ]]; then
  node scripts/summarize-cpu-profile-hotspots.js "$output_dir"
  cpu_summary_status=$?
else
  printf "CPU profiling disabled for concurrency-safe timing run.\\n" > "$output_dir/cpu-profile-summary.md"
  cpu_summary_status=0
fi
node scripts/summarize-schema-migration-timings.js "$output_dir/schema-migration-timings.jsonl" "$output_dir/schema-migration-summary.md"
schema_summary_status=$?
profile_count="$(find "$output_dir/cpu" -type f -name "*.cpuprofile" | wc -l | tr -d " ")"
printf "\nFull-suite CPU profiles captured: %s\n" "$profile_count"
if [ "$summary_status" -ne 0 ]; then exit "$summary_status"; fi
if [ "$graph_status" -ne 0 ]; then exit "$graph_status"; fi
if [ "$cpu_summary_status" -ne 0 ]; then exit "$cpu_summary_status"; fi
if [ "$schema_summary_status" -ne 0 ]; then exit "$schema_summary_status"; fi
exit "$test_status"
