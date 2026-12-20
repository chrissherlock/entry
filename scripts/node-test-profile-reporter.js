// Opt-in reporter: emit timing metadata only, never test stdout/stderr or errors.
export default async function* testProfileReporter(source) {
  for await (const event of source) {
    if (event.type === 'test:complete') {
      const data = event.data;
      const details = data.details || {};
      yield JSON.stringify({
        kind: 'test', testId: data.testId, parentId: data.parentId ?? null,
        name: data.name, file: data.file, entryFile: data.entryFile ?? null, line: data.line ?? null,
        nesting: data.nesting, testType: details.type ?? 'test',
        durationMs: details.duration_ms ?? null, passed: details.passed ?? null,
        skipped: data.skip ?? false, todo: data.todo ?? false,
      }) + '\n';
    } else if (event.type === 'test:summary') {
      const data = event.data;
      yield JSON.stringify({
        kind: 'summary', file: data.file ?? null,
        durationMs: data.duration_ms, success: data.success, counts: data.counts,
      }) + '\n';
    }
  }
}
