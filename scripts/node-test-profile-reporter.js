// Opt-in reporter: emit test timing metadata and bounded failure diagnostics only.
// Never record test stdout/stderr or arbitrary test payloads.
export default async function* testProfileReporter(source) {
  for await (const event of source) {
    if (event.type === 'test:complete') {
      const data = event.data;
      const details = data.details || {};
      const error = details.error || data.error || null;
      const failure = details.passed === false && error
        ? {
            name: String(error.name || 'Error').slice(0, 120),
            message: String(error.message || error).slice(0, 2000),
            code: error.code == null ? null : String(error.code).slice(0, 120),
            stack: String(error.stack || '').slice(0, 6000),
          }
        : undefined;
      yield JSON.stringify({
        kind: 'test', testId: data.testId, parentId: data.parentId ?? null,
        name: data.name, file: data.file, entryFile: data.entryFile ?? null, line: data.line ?? null,
        nesting: data.nesting, testType: details.type ?? 'test',
        durationMs: details.duration_ms ?? null, passed: details.passed ?? null,
        skipped: data.skip ?? false, todo: data.todo ?? false,
        failure,
      }) + '\n';
    } else if (event.type === 'test:diagnostic') {
      const data = event.data;
      const message = String(data.message || '');
      // The Catalog concurrency test emits redacted SQL and lock timings under
      // this exact prefix. Preserve that bounded evidence in profiling artifacts;
      // do not record arbitrary test diagnostics or payloads.
      if (message.startsWith('Concurrent deletion SQLite diagnostics:')) {
        yield JSON.stringify({
          kind: 'diagnostic',
          file: data.file ?? null,
          line: data.line ?? null,
          message: message.slice(0, 40000),
        }) + '\n';
      }
    } else if (event.type === 'test:summary') {
      const data = event.data;
      yield JSON.stringify({
        kind: 'summary', file: data.file ?? null,
        durationMs: data.duration_ms, success: data.success, counts: data.counts,
      }) + '\n';
    }
  }
}
