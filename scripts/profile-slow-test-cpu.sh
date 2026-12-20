#!/usr/bin/env bash
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

output_dir="${ENTRY_TEST_CPU_PROFILE_DIR:-.artifacts/unit-test-profile/cpu}"
mkdir -p "$output_dir"

# Targets selected from the first complete timing pass (473 tests, 8 workers).
files=(
  "test/integration/catalog/catalog-lifecycle-deployment.test.js"
  "test/request-tracing-auth.test.js"
  "test/receivables-tenant-lifecycle.test.js"
  "test/receivables-books-reconciliation-tenant.test.js"
  "test/receivables-http.test.js"
)

overall_status=0
for file in "${files[@]}"; do
  if [ ! -f "$file" ]; then
    printf 'Missing CPU profile target: %s\n' "$file" >&2
    overall_status=1
    continue
  fi

  name="$(basename "$file" .test.js)"
  profile_dir="$output_dir/$name"
  mkdir -p "$profile_dir"
  start_ns="$(date +%s%N)"
  profile_options="--cpu-prof --cpu-prof-dir=$profile_dir"
  NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }$profile_options" \
    node --test --test-concurrency=1 "$file" >"$profile_dir/test-output.log" 2>&1
  status=$?
  end_ns="$(date +%s%N)"
  duration_ms=$(((end_ns - start_ns) / 1000000))
  rm -f "$profile_dir/test-output.log"

  profile_count="$(find "$profile_dir" -maxdepth 1 -type f -name '*.cpuprofile' | wc -l | tr -d ' ')"
  printf '{"testFile":"%s","nodeVersion":"%s","durationMs":%s,"exitCode":%s,"cpuProfileCount":%s}\n' \
    "$file" "$(node --version)" "$duration_ms" "$status" "$profile_count" >"$profile_dir/metadata.json"

  printf '%s: %sms, exit=%s, profiles=%s\n' "$file" "$duration_ms" "$status" "$profile_count"
  if [ "$status" -ne 0 ] || [ "$profile_count" -eq 0 ]; then
    overall_status=1
  fi
done

cat >"$output_dir/README.md" <<'EOF'
# Targeted Node.js CPU profiles

Each subdirectory corresponds to one slow test file selected from the initial timing report.
Raw V8 .cpuprofile files can be opened in Chrome DevTools (Performance panel > Load profile)
or compatible profile viewers.

The test file was run alone with test concurrency 1. NODE_OPTIONS=--cpu-prof is inherited by
the Node test runner and its isolated test process, so a directory may contain both runner and
test-worker profiles. Use metadata.json to map each directory to its test file and run duration.

These are CPU-sampling profiles, not wall-clock traces: they will not explain time spent sleeping,
waiting for network I/O, or blocked on external processes. The separate timing report provides
the wall-clock context.
EOF

exit "$overall_status"
