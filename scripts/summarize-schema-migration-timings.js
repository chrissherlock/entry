#!/usr/bin/env node
import fs from 'node:fs';

const inputPath = process.argv[2];
const outputPath = process.argv[3];
if (!inputPath || !outputPath) {
  console.error('Usage: node scripts/summarize-schema-migration-timings.js <input.jsonl> <output.md>');
  process.exit(2);
}
if (!fs.existsSync(inputPath)) {
  fs.writeFileSync(outputPath, ['# Schema migration timings', '', 'No timing records were captured.', ''].join(String.fromCharCode(10)));
  process.exit(0);
}
const records = fs.readFileSync(inputPath, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((line) => JSON.parse(line));
const groups = new Map();
for (const record of records) {
  const key = [record.event, record.dbName || '', record.version ?? ''].join('|');
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(record);
}
const percentile = (values, p) => values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)];
const lines = ['# Schema migration timing summary', '', 'Captured ' + records.length + ' timing events.', '', '| Event | DB | Version | Count | Median total (ms) | p95 total (ms) | Mean total (ms) |', '|---|---|---:|---:|---:|---:|---:|'];
for (const [key, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const [event, dbName, version] = key.split('|');
  const totals = group.map((r) => Number(r.totalMs || 0)).sort((a, b) => a - b);
  const mean = totals.reduce((sum, value) => sum + value, 0) / totals.length;
  lines.push('| ' + event + ' | ' + dbName + ' | ' + (version || '—') + ' | ' + group.length + ' | ' + percentile(totals, 0.5).toFixed(3) + ' | ' + percentile(totals, 0.95).toFixed(3) + ' | ' + mean.toFixed(3) + ' |');
  const phases = [...new Set(group.flatMap((r) => Object.keys(r.phases || {})))].sort();
  lines.push('', '**' + event + ' ' + dbName + (version ? ' v' + version : '') + ' phase breakdown**', '', '| Phase | Median (ms) | p95 (ms) | Mean (ms) |', '|---|---:|---:|---:|');
  for (const phase of phases) {
    const values = group.map((r) => Number(r.phases?.[phase] || 0)).sort((a, b) => a - b);
    const phaseMean = values.reduce((sum, value) => sum + value, 0) / values.length;
    lines.push('| ' + phase + ' | ' + percentile(values, 0.5).toFixed(3) + ' | ' + percentile(values, 0.95).toFixed(3) + ' | ' + phaseMean.toFixed(3) + ' |');
  }
  lines.push('');
}
fs.writeFileSync(outputPath, lines.join(String.fromCharCode(10)) + String.fromCharCode(10));
console.log('Wrote schema migration timing summary: ' + outputPath);
