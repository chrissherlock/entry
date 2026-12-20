const fs = require('node:fs');
const { threadId } = require('node:worker_threads');
const target = process.env.ENTRY_TEST_PROFILE_PROCESS_MAP;
if (target) {
  const record = { event: 'start', pid: process.pid, ppid: process.ppid, threadId, argv: process.argv.slice(1), startedAt: Date.now() };
  try { fs.appendFileSync(target, JSON.stringify(record) + '\n'); } catch {}
  process.on('exit', (code) => {
    try { fs.appendFileSync(target, JSON.stringify({ event: 'exit', pid: process.pid, threadId, code, endedAt: Date.now() }) + '\n'); } catch {}
  });
}
