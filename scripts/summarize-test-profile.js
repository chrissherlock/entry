import fs from 'node:fs';
import path from 'node:path';

const [inputPath, outputDir, elapsedArg, concurrencyArg] = process.argv.slice(2);
if (!inputPath || !outputDir) throw new Error('Usage: node scripts/summarize-test-profile.js <events.jsonl> <output-dir> [elapsed-ms] [concurrency]');

const events = fs.readFileSync(inputPath, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const tests = events.filter((event) => event.kind === 'test');
const summaries = events.filter((event) => event.kind === 'summary');
const relativeFile = (file) => file ? path.relative(process.cwd(), file).split(path.sep).join('/') : '<unknown>';
const testKey = (event) => relativeFile(event.file || event.entryFile) + '#' + event.testId;
const parentKeys = new Set(tests.filter((event) => event.parentId !== null).map((event) => relativeFile(event.file || event.entryFile) + '#' + event.parentId));
const leafTests = tests.filter((event) => {
  const file = relativeFile(event.file || event.entryFile);
  const name = String(event.name || '');
  const samePath = (left, right) => {
    if (!left || !right) return false;
    return left === right || path.resolve(left) === path.resolve(right);
  };
  const isSyntheticFileRoot = samePath(name, file) || samePath(name, event.entryFile);
  return event.testType !== 'suite' && !isSyntheticFileRoot && !parentKeys.has(testKey(event));
});

const fileSummaries = summaries.filter((event) => event.file).map((event) => ({
  file: relativeFile(event.file), durationMs: event.durationMs, success: event.success, counts: event.counts,
})).sort((a, b) => b.durationMs - a.durationMs);

const slowestTests = leafTests.map((event) => ({
  name: event.name, file: relativeFile(event.file), line: event.line, nesting: event.nesting,
  durationMs: event.durationMs, passed: event.passed, skipped: event.skipped, todo: event.todo,
})).filter((event) => Number.isFinite(event.durationMs)).sort((a, b) => b.durationMs - a.durationMs);

const finalSummary = summaries.find((event) => !event.file) || null;
const result = {
  generatedAt: new Date().toISOString(), nodeVersion: process.version,
  concurrency: Number(concurrencyArg) || 8, elapsedWallMs: Number(elapsedArg) || null,
  testRunnerSummary: finalSummary, fileCount: fileSummaries.length,
  leafTestCount: leafTests.length, fileSummaries, slowestTests,
  notes: [
    'Test durations include their associated hooks.',
    'Nested parent tests are excluded from the slowest-test ranking to avoid double-counting child tests.',
    'File durations are per-file process wall time; elapsedWallMs measures the complete command.',
    'This timing pass does not enable CPU profiling; use it to select targets for narrower V8 CPU profiles.',
  ],
};

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
const ms = (value) => Number.isFinite(value) ? value.toFixed(1) : 'n/a';
const lines = [
  '# Node.js unit-test profiling summary', '',
  '- Node: ' + result.nodeVersion,
  '- Test concurrency: ' + result.concurrency,
  '- Total elapsed wall time: ' + ms(result.elapsedWallMs) + ' ms',
  '- Test-runner tests: ' + (finalSummary?.counts?.tests ?? 'n/a'),
  '- Passed: ' + (finalSummary?.counts?.passed ?? 'n/a') + '; failed: ' + (finalSummary?.counts?.failed ?? 'n/a') + '; skipped: ' + (finalSummary?.counts?.skipped ?? 'n/a'),
  '- Test files with summaries: ' + result.fileCount,
  '- Leaf test cases ranked: ' + result.leafTestCount, '',
  '## Slowest test files', '',
  '| Rank | File | Duration (ms) | Tests | Passed | Failed |',
  '|---:|---|---:|---:|---:|---:|',
  ...fileSummaries.slice(0, 25).map((file, index) => '| ' + (index + 1) + ' | ' + file.file + ' | ' + ms(file.durationMs) + ' | ' + (file.counts?.tests ?? 'n/a') + ' | ' + (file.counts?.passed ?? 'n/a') + ' | ' + (file.counts?.failed ?? 'n/a') + ' |'),
  '', '## Slowest individual tests', '',
  '| Rank | Test | File:line | Duration (ms) |',
  '|---:|---|---|---:|',
  ...slowestTests.slice(0, 40).map((test, index) => '| ' + (index + 1) + ' | ' + test.name.replaceAll('|', '\\|') + ' | ' + test.file + ':' + (test.line ?? '?') + ' | ' + ms(test.durationMs) + ' |'),
  '', '## Interpretation', '',
  '- File duration is the wall-clock duration of each isolated test-file process, not CPU time.',
  '- Individual test duration includes hooks; parent tests with nested children are excluded to avoid double-counting.',
  '- A slow test may wait on I/O, timers, child processes or server startup rather than consume CPU.',
  '- This diagnostic does not change the normal required CI test command.', '',
];
fs.writeFileSync(path.join(outputDir, 'summary.md'), lines.join('\n') + '\n');
console.log(lines.join('\n'));
