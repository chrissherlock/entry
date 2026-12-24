#!/usr/bin/env bash
set -uo pipefail

# Run each Node test file in an isolated process for failure diagnostics.
diagnostics_dir="\${DIAGNOSTICS_DIR_OVERRIDE:-\${RUNNER_TEMP:-\${TMPDIR:-/tmp}}/entry-test-diagnostics}"
test_root="\${DIAGNOSTIC_TEST_ROOT:-test}"
rm -rf "$diagnostics_dir"
mkdir -p "$diagnostics_dir/results"
export DIAGNOSTICS_DIR="$diagnostics_dir"

test_files_list="$diagnostics_dir/test-files.list"
runnable_files_list="$diagnostics_dir/runnable-test-files.list"
find "$test_root" -type f -name '*.test.js' -print0 | sort -z >"$test_files_list"
if [ ! -s "$test_files_list" ]; then
  printf '::warning::No Node test files were discovered under %s/; isolated diagnostics could not run.\n' "$test_root"
  exit 0
fi

# The mixed receipt OCR file is covered by dedicated PDF/Poppler and Tesseract
# CI jobs. Exclude it before xargs so Node-only diagnostic shards need no OCR
# binaries. Keep an explicit SKIP row in the diagnostic summary.
: >"$runnable_files_list"
while IFS= read -r -d '' file; do
  case "$file" in
    *receipt-ocr.test.js)
      result_file="$diagnostics_dir/results/$file.result"
      mkdir -p "$(dirname "$result_file")"
      printf 'SKIP\t0\t0\t%s\n' "$file" >"$result_file"
      printf 'SKIP %s (covered by dedicated OCR CI jobs)\n' "$file"
      ;;
    *)
      printf '%s\0' "$file" >>"$runnable_files_list"
      ;;
  esac
done <"$test_files_list"

diagnostic_status=0
if [ -s "$runnable_files_list" ]; then
  xargs -0 -r -P 4 -n 1 bash -c '
    file="$1"
    log_file="$DIAGNOSTICS_DIR/$file.log"
    result_file="$DIAGNOSTICS_DIR/results/$file.result"
    mkdir -p "$(dirname "$log_file")" "$(dirname "$result_file")"
    start_ns="$(date +%s%N)"

    timeout --signal=TERM --kill-after=5s 90s node --test --test-skip-pattern="PDF text-layer extraction|Tesseract OCR" --test-reporter=spec "$file" >"$log_file" 2>&1
    result=$?

    end_ns="$(date +%s%N)"
    duration_ms=$(((end_ns - start_ns) / 1000000))

    if [ "$result" -eq 0 ]; then
      printf "PASS\t0\t%s\t%s\n" "$duration_ms" "$file" >"$result_file"
      printf "PASS %s (%sms)\n" "$file" "$duration_ms"
      exit 0
    fi

    if [ "$result" -eq 124 ] || [ "$result" -eq 137 ]; then
      status="TIMEOUT"
      printf "::error file=%s::Test file exceeded the 90-second diagnostic limit (%sms).\n" "$file" "$duration_ms"
    else
      status="FAIL"
      printf "::error file=%s::Isolated test file exited with status %s (%sms).\n" "$file" "$result" "$duration_ms"
    fi

    printf "%s\t%s\t%s\t%s\n" "$status" "$result" "$duration_ms" "$file" >"$result_file"
    cat "$log_file"
    exit 1
  ' _ <"$runnable_files_list"
  diagnostic_status=$?
fi

summary_file="$diagnostics_dir/summary.tsv"
printf "status\texit_code\tduration_ms\ttest_file\n" >"$summary_file"
while IFS= read -r -d '' result_file; do
  cat "$result_file" >>"$summary_file"
done < <(find "$diagnostics_dir/results" -type f -name '*.result' -print0 | sort -z)

tab="$(printf '\t')"
sorted_summary="$diagnostics_dir/summary-sorted.tsv"
{
  head -n 1 "$summary_file"
  tail -n +2 "$summary_file" | sort -t "$tab" -k3,3nr
} >"$sorted_summary"
printf '\nPer-file diagnostic summary (longest first):\n'
cat "$sorted_summary"

read -r passed skipped failed timed_out < <(
  awk -F '\t' '
    NR > 1 {
      if ($1 == "PASS") passed++
      else if ($1 == "SKIP") skipped++
      else if ($1 == "TIMEOUT") timed_out++
      else failed++
    }
    END { printf "%d %d %d %d\n", passed, skipped, failed, timed_out }
  ' "$summary_file"
)

printf '\nDiagnostic totals: %s passed, %s skipped, %s failed, %s timed out.\n' "$passed" "$skipped" "$failed" "$timed_out"
printf "Diagnostic summary: %s\n" "$summary_file"

if [ "$diagnostic_status" -eq 0 ]; then
  find "$diagnostics_dir" -type f -name '*.log' -delete
else
  printf "::warning::One or more isolated tests failed; the original shard failure remains authoritative.\n"
  printf "Failure logs retained in: %s\n" "$diagnostics_dir"
fi

# This script is diagnostic-only. The original shard step owns the job failure.
exit 0
