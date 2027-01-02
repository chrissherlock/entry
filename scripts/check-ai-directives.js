#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const START = '<!-- ste-writing:start -->';
const END = '<!-- ste-writing:end -->';
const POINTERS = {
  'CLAUDE.md': '@AGENTS.md\n\nFor issue work, keep one independently testable behaviour per acceptance criterion. Use the dependency graph to run independent unblocked gates in parallel; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules in AGENTS.md and the canonical issue-tracking standard.\n',
  'GEMINI.md': '@./AGENTS.md\n\nFor issue work, keep one independently testable behaviour per acceptance criterion. Use the dependency graph to run independent unblocked gates in parallel; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules in AGENTS.md and the canonical issue-tracking standard.\n',
  '.github/copilot-instructions.md': "Read and follow [AGENTS.md](../AGENTS.md) and [.ste-dictionary.yaml](../.ste-dictionary.yaml). These are the repository instruction sources. Keep one independently testable behaviour per acceptance criterion; use dependency-driven parallel lanes for independent work and serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules.\n",
  '.cursor/rules/00-agents.mdc': "---\ndescription: Repository-wide agent instructions\nalwaysApply: true\n---\nRead and follow [AGENTS.md](../../AGENTS.md) and [.ste-dictionary.yaml](../../.ste-dictionary.yaml). Keep one independently testable behaviour per acceptance criterion. Use dependency-driven parallel lanes for independent work; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules.\n",
  '.windsurfrules': "Read and follow AGENTS.md and .ste-dictionary.yaml. Keep one independently testable behaviour per acceptance criterion. Use dependency-driven parallel lanes for independent work; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules.\n",
  '.clinerules': "Read and follow AGENTS.md and .ste-dictionary.yaml. Keep one independently testable behaviour per acceptance criterion. Use dependency-driven parallel lanes for independent work; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules.\n",
  '.agent/rules/rules.md': "Read and follow [AGENTS.md](../../AGENTS.md) and [.ste-dictionary.yaml](../../.ste-dictionary.yaml). Keep one independently testable behaviour per acceptance criterion. Use dependency-driven parallel lanes for independent work; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules.\n",
    'QWEN.md': "@AGENTS.md\n\nFor issue work, keep one independently testable behaviour per acceptance criterion. Use the dependency graph to run independent unblocked gates in parallel; serialize only genuine dependencies or shared-resource conflicts. Follow exact-head CI and per-gate evidence rules in AGENTS.md and the canonical issue-tracking standard.\n\nPer-gate live issue-text evidence update (mandatory): Update the live GitHub issue body after each verified acceptance gate. Record a concise explanation of what changed and the executed evidence under that gate's own completed-work/evidence item, not only in the gate-evidence table. Tick the gate checkbox, progress row, current status and update log in the same edit. Re-fetch and confirm the saved evidence before starting the next gate. Do not defer gate explanations until closure.\n\nAC-00 governance gate (mandatory): Whenever an issue contains AC-00, tick it and record its completed-work/evidence item as soon as the progress dashboard and AC-00 contract are in place. Include AC-00 in the same live issue edit as the first verified gate or dashboard verification. AC-00 remains excluded from the meter but must never remain unchecked at completion.\n"
};
const SCRIPTS = {
  'lint:ste': 'node scripts/check-ste.js',
  'lint:ai-directives': 'node scripts/check-ai-directives.js'
};
const file = name => path.join(ROOT, name);
const read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null;
const write = (name, value) => {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), value);
};

function committedFile(name) {
  try {
    return execFileSync('git', ['show', 'HEAD:' + name], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return null;
  }
}

function steBlock(source) {
  if (source === null) return null;
  const start = source.indexOf(START);
  const end = source.indexOf(END, start);
  return start < 0 || end < 0 ? null : source.slice(start, end + END.length);
}

function replaceSteBlock(current, canonical, committedAgents) {
  if (current === null) return committedAgents;
  const start = current.indexOf(START);
  const end = current.indexOf(END, start);
  if (start >= 0 && end >= 0) {
    return current.slice(0, start) + canonical + current.slice(end + END.length);
  }
  return current.trimEnd() + String.fromCharCode(10, 10) + canonical + String.fromCharCode(10);
}

function main() {
  const fix = process.argv.includes('--fix');
  const findings = [];
  const committedAgents = committedFile('AGENTS.md');
  const canonicalBlock = steBlock(committedAgents);
  const canonicalDictionary = committedFile('.ste-dictionary.yaml');
  const canonicalChecker = committedFile('scripts/check-ste.js');

  let agents = read('AGENTS.md');
  if (canonicalBlock === null) findings.push('Committed AGENTS.md has no marked STE section');
  else if (steBlock(agents) !== canonicalBlock) {
    findings.push('AGENTS.md STE section is missing or differs from the committed source');
    if (fix) {
      agents = replaceSteBlock(agents, canonicalBlock, committedAgents);
      write('AGENTS.md', agents);
    }
  }

  if (canonicalDictionary === null) findings.push('Committed .ste-dictionary.yaml is missing');
  else if (read('.ste-dictionary.yaml') !== canonicalDictionary) {
    findings.push('.ste-dictionary.yaml is missing or differs from the committed source');
    if (fix) write('.ste-dictionary.yaml', canonicalDictionary);
  }

  if (canonicalChecker === null) findings.push('Committed scripts/check-ste.js is missing');
  else if (read('scripts/check-ste.js') !== canonicalChecker) {
    findings.push('scripts/check-ste.js is missing or differs from the committed source');
    if (fix) write('scripts/check-ste.js', canonicalChecker);
  }

  for (const [name, expected] of Object.entries(POINTERS)) {
    if (read(name) !== expected) {
      findings.push(name + ' is missing or differs from its canonical pointer');
      if (fix) write(name, expected);
    }
  }

  const packageText = read('package.json');
  if (packageText === null) findings.push('package.json is missing');
  else {
    try {
      const data = JSON.parse(packageText);
      let changed = false;
      data.scripts ||= {};
      for (const [name, command] of Object.entries(SCRIPTS)) {
        if (data.scripts[name] !== command) {
          findings.push('package.json script ' + name + ' is missing or differs');
          if (fix) { data.scripts[name] = command; changed = true; }
        }
      }
      if (fix && changed) write('package.json', JSON.stringify(data, null, 2) + '\n');
    } catch {
      findings.push('package.json is not valid JSON');
    }
  }

  if (fix) {
    const remaining = [];
    if (canonicalBlock === null || steBlock(read('AGENTS.md')) !== canonicalBlock) remaining.push('AGENTS.md STE section');
    if (canonicalDictionary === null || read('.ste-dictionary.yaml') !== canonicalDictionary) remaining.push('.ste-dictionary.yaml');
    if (canonicalChecker === null || read('scripts/check-ste.js') !== canonicalChecker) remaining.push('scripts/check-ste.js');
    for (const [name, expected] of Object.entries(POINTERS)) if (read(name) !== expected) remaining.push(name);
    try {
      const data = JSON.parse(read('package.json'));
      for (const [name, command] of Object.entries(SCRIPTS)) if (data.scripts?.[name] !== command) remaining.push('package.json:' + name);
    } catch {
      remaining.push('package.json');
    }
    if (remaining.length) {
      console.error('Repair incomplete: ' + remaining.join(', '));
      process.exitCode = 1;
    } else {
      console.log('AI directive governance files repaired from committed sources.');
    }
    return;
  }

  if (findings.length) {
    for (const item of findings) console.error('FAIL: ' + item);
    console.error('AI directive check: ' + findings.length + ' finding(s)');
    process.exitCode = 1;
  } else {
    console.log('AI directive check: all required files and pointers match.');
  }
}
main();
