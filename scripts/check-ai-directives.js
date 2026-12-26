#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const START = '<!-- ste-writing:start -->';
const END = '<!-- ste-writing:end -->';
const BLOCK = "<!-- ste-writing:start -->\n## 10. Simplified Technical English writing standard (80% target)\n\nThis repository uses an **80% ASD-STE100-informed writing standard**. This is an internal writing target. It is not official ASD-STE100 certification. Never claim official ASD-STE100 certification.\n\n### Scope\nApply this standard to all user-facing UI microcopy, error messages, inline help, `/manual/`, `docs/`, and `devdocs/` prose. Apply it to other user-facing text when you edit that text. Do not rewrite historical material outside the task scope.\n\n### Structure and grammar\n- Keep each procedural step to **20 words maximum**. Use one action per sentence unless actions occur at the same time.\n- Keep each descriptive sentence to **25 words maximum**. Keep each paragraph to **six sentences maximum**.\n- Use the imperative mood for procedures. Use active voice throughout. Use passive voice in descriptions only when the actor is unknown.\n- Use only infinitive, imperative, simple present, simple past and simple future verb forms. Avoid progressive `-ing` verb forms.\n- Do not use vague modals such as `should`, `would` or `might` for hard rules. State hard rules directly.\n- Use no more than three consecutive nouns in a noun cluster.\n- Use one canonical term for each concept. Do not rotate synonyms such as `check`, `verify`, `confirm` and `ensure`.\n- Keep articles: use `the`, `a` and `an` where grammar requires them.\n- Put the command or condition first in a hazard statement. State the risk after it.\n\n### Bans\n- Do not use semicolons in prose.\n- Do not use em-dashes in UI copy.\n- Do not use marketing language or conversational filler.\n- Do not use AI filler terms such as `delve`, `leverage`, `seamless`, `robust`, `utilize` or `streamline`.\n\n### Vocabulary and protected content\n- Follow the canonical vocabulary and replacement map in `.ste-dictionary.yaml`.\n- Do not alter code blocks, identifiers, API paths, CLI commands, SQL, version strings or quoted error text.\n- Do not invent facts or remove qualifiers such as `if`, `unless` and `only`.\n- Preserve uncertainty. Do not change `may` into `is`.\n- Do not expose internal plumbing terms in user-facing copy when the dictionary bans them.\n\n### Verification\nAfter you edit documentation, user-facing copy or AI directives, run:\n\n```sh\nnpm run lint:ste && npm run lint:ai-directives\n```\n\nFix new findings in the changed content. Report existing findings as baseline findings. Do not mass-rewrite unrelated historical files.\n<!-- ste-writing:end -->";
const DICTIONARY = "approved_technical_nouns:\n  - account\n  - approval\n  - asset\n  - balance\n  - batch\n  - bill\n  - book\n  - credit\n  - debit\n  - drawer\n  - entity\n  - GST\n  - invoice\n  - journal\n  - ledger\n  - lease\n  - loan\n  - pay run\n  - period\n  - receipt\n  - reconciliation\n  - reversal\n  - role\n  - SoD\n  - supplier\n  - tax code\n  - trial balance\n  - workbench\n\napproved_technical_verbs:\n  - approve\n  - close\n  - create\n  - draft\n  - match\n  - post\n  - reconcile\n  - release\n  - reverse\n  - save\n  - submit\n  - void\n\nreplacements:\n  utilize: use\n  leverage: use\n  commence: start\n  terminate: stop\n  \"prior to\": before\n  \"subsequent to\": after\n  \"in order to\": to\n  ensure: \"make sure\"\n  verify: check\n  attempt: try\n  assist: help\n  purchase: buy\n  display: show\n  modify: change\n  obtain: get\n\nbanned_in_user_copy:\n  - outbox\n  - anchors\n  - cutover\n  - subledger\n  - ledger-event\n  - seamless\n  - delve\n  - robust\n  - streamline\n  - empower\n  - unlock\n";
const STE_CHECKER = "#!/usr/bin/env node\nimport fs from 'node:fs';\nimport path from 'node:path';\n\nconst ROOT = process.cwd();\nconst DICTIONARY_PATH = path.join(ROOT, '.ste-dictionary.yaml');\nconst DEFAULT_DIRS = ['docs', 'devdocs', 'manual', 'public/manual'];\nconst PROCEDURE_START = /^(?:(?:\\d+[.)]|[-*+])\\s+)?(?:click|select|enter|type|open|close|choose|press|save|submit|create|delete|remove|add|go|return|run|use|set|clear|upload|download|install|start|stop|approve|post|match|reconcile|release|reverse|void|check|read|write|copy|paste|sign in|sign out|log in|log out|do not|never|always|make sure)\\b/i;\nconst escapePattern = value => value.replace(/[.*+?^$|()[\\]{}\\\\]/g, '\\\\$&');\n\nfunction readDictionary() {\n  if (!fs.existsSync(DICTIONARY_PATH)) throw new Error('Missing .ste-dictionary.yaml');\n  const result = { replacements: {}, banned: [] };\n  let section = '';\n  for (const raw of fs.readFileSync(DICTIONARY_PATH, 'utf8').split(/\\r?\\n/)) {\n    const line = raw.trim();\n    if (!line || line.startsWith('#')) continue;\n    if (!raw.startsWith(' ') && line.endsWith(':')) {\n      section = line.slice(0, -1);\n      continue;\n    }\n    if (section === 'replacements') {\n      const match = line.match(/^(\"?[^:\"]+\"?|[^:]+):\\s*(.+)$/);\n      if (match) result.replacements[match[1].replace(/^\"|\"$/g, '').toLowerCase()] = match[2].replace(/^\"|\"$/g, '');\n    } else if (section === 'banned_in_user_copy' && line.startsWith('- ')) {\n      result.banned.push(line.slice(2).replace(/^\"|\"$/g, '').toLowerCase());\n    }\n  }\n  return result;\n}\n\nfunction stripProtected(source) {\n  return source\n    .replace(/^---\\s*[\\s\\S]*?\\n---\\s*$/m, '')\n    .replace(/<!--[\\s\\S]*?-->/g, ' ')\n    .replace(/^\\`\\`\\`[\\s\\S]*?^\\`\\`\\`\\s*$/gm, ' ')\n    .replace(/^~~~[\\s\\S]*?^~~~\\s*$/gm, ' ')\n    .replace(/\\`[^\\`]*\\`/g, ' ')\n    .replace(/^\\s*\\|.*\\|\\s*$/gm, ' ')\n    .replace(/^\\s{0,3}#{1,6}\\s+.*$/gm, ' ')\n    .replace(/<[^>]+>/g, ' ')\n    .replace(/!?\\[([^\\]]+)\\]\\([^)]+\\)/g, '$1')\n    .replace(/^\\s*>\\s?/gm, '');\n}\n\nfunction wordCount(value) {\n  return (value.match(/[A-Za-z0-9]+(?:['’][A-Za-z]+)?(?:-[A-Za-z0-9]+)*/g) || []).length;\n}\n\nfunction sentences(value) {\n  return value.split(/(?<=[.!?])\\s+(?=[A-Z0-9])/).map(item => item.trim()).filter(Boolean);\n}\n\nfunction inspectFile(file, dictionary) {\n  const source = stripProtected(fs.readFileSync(file, 'utf8'));\n  const findings = [];\n  const lines = source.split(/\\r?\\n/);\n  let paragraph = [];\n  let firstLine = 1;\n  const flush = () => {\n    const value = paragraph.join(' ').trim();\n    paragraph = [];\n    if (!value) return;\n    const parts = sentences(value);\n    if (parts.length > 6) findings.push({ line: firstLine, rule: 'paragraph-sentences', detail: `${parts.length} sentences (maximum 6)` });\n    for (const sentence of parts) {\n      const procedural = PROCEDURE_START.test(sentence);\n      const limit = procedural ? 20 : 25;\n      const words = wordCount(sentence);\n      if (words > limit) findings.push({ line: firstLine, rule: procedural ? 'procedural-step-words' : 'descriptive-sentence-words', detail: `${words} words (maximum ${limit})` });\n      if (sentence.includes(';')) findings.push({ line: firstLine, rule: 'semicolon', detail: 'Semicolons are not allowed in prose' });\n    }\n  };\n  for (let index = 0; index < lines.length; index += 1) {\n    const line = lines[index];\n    const isListItem = /^\\s*(?:[-*+]\\s+|\\d+[.)]\\s+)/.test(line);\n    if (!line.trim() || isListItem) {\n      flush();\n      if (line.trim()) { firstLine = index + 1; paragraph.push(line); flush(); }\n      continue;\n    }\n    if (/^\\s*(?:\\|.*\\||#{1,6}\\s)/.test(line)) { flush(); continue; }\n    if (!paragraph.length) firstLine = index + 1;\n    paragraph.push(line);\n  }\n  flush();\n\n  for (const [term, replacement] of Object.entries(dictionary.replacements)) {\n    const pattern = new RegExp(`\\\\b${escapePattern(term)}\\\\b`, 'gi');\n    let match;\n    while ((match = pattern.exec(source)) !== null) findings.push({ line: source.slice(0, match.index).split('\\n').length, rule: 'replacement', detail: `Use \"${replacement}\" instead of \"${term}\"` });\n  }\n  const lower = source.toLowerCase();\n  for (const term of dictionary.banned) {\n    const pattern = new RegExp(`\\\\b${escapePattern(term)}\\\\b`, 'gi');\n    let match;\n    while ((match = pattern.exec(lower)) !== null) findings.push({ line: lower.slice(0, match.index).split('\\n').length, rule: 'banned-term', detail: `\"${term}\" is not allowed in user copy` });\n  }\n  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));\n}\n\nfunction collectFiles(args) {\n  if (args.length) return args.map(value => path.resolve(ROOT, value));\n  const found = [];\n  const visit = directory => {\n    if (!fs.existsSync(directory)) return;\n    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {\n      const full = path.join(directory, entry.name);\n      if (entry.isDirectory()) visit(full);\n      else if (entry.isFile() && /\\.(?:md|mdx|html|txt)$/i.test(entry.name)) found.push(full);\n    }\n  };\n  for (const directory of DEFAULT_DIRS) visit(path.join(ROOT, directory));\n  return found;\n}\n\nlet dictionary;\ntry { dictionary = readDictionary(); }\ncatch (error) { console.error(error.message); process.exit(2); }\nconst files = collectFiles(process.argv.slice(2));\nlet total = 0;\nfor (const file of files) {\n  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {\n    console.error(`Missing file: ${path.relative(ROOT, file)}`);\n    total += 1;\n    continue;\n  }\n  for (const finding of inspectFile(file, dictionary)) {\n    console.error(`${path.relative(ROOT, file)}:${finding.line}: [${finding.rule}] ${finding.detail}`);\n    total += 1;\n  }\n}\nconsole.log(`STE check: ${files.length} file(s), ${total} finding(s)`);\nprocess.exitCode = total ? 1 : 0;\n";
const POINTERS = {"CLAUDE.md":"@AGENTS.md\n","GEMINI.md":"@./AGENTS.md\n",".github/copilot-instructions.md":"Read and follow [AGENTS.md](../AGENTS.md) and [.ste-dictionary.yaml](../.ste-dictionary.yaml). These files are the repository instruction sources.\n",".cursor/rules/00-agents.mdc":"---\ndescription: Repository-wide agent instructions\nalwaysApply: true\n---\nRead and follow [AGENTS.md](../../AGENTS.md) and [.ste-dictionary.yaml](../../.ste-dictionary.yaml). Keep all rules in AGENTS.md.\n",".windsurfrules":"Read and follow AGENTS.md and .ste-dictionary.yaml. Keep all rules in AGENTS.md.\n",".clinerules":"Read and follow AGENTS.md and .ste-dictionary.yaml. Keep all rules in AGENTS.md.\n",".agent/rules/rules.md":"Read and follow [AGENTS.md](../../AGENTS.md) and [.ste-dictionary.yaml](../../.ste-dictionary.yaml). Keep all rules in AGENTS.md.\n"};
const SCRIPTS = { 'lint:ste': 'node scripts/check-ste.js', 'lint:ai-directives': 'node scripts/check-ai-directives.js' };
const file = name => path.join(ROOT, name);
const read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null;
const write = (name, value) => { fs.mkdirSync(path.dirname(file(name)), { recursive: true }); fs.writeFileSync(file(name), value); };

function main() {
  const fix = process.argv.includes('--fix');
  const findings = [];
  let agents = read('AGENTS.md');
  if (agents === null) findings.push('AGENTS.md is missing');
  else {
    const blockStart = agents.indexOf(START);
    const blockEnd = agents.indexOf(END, blockStart);
    const expected = blockStart >= 0 && blockEnd >= 0
      ? agents.slice(0, blockStart) + BLOCK + agents.slice(blockEnd + END.length)
      : agents.trimEnd() + String.fromCharCode(10, 10) + BLOCK;
    if (agents !== expected) {
      findings.push('AGENTS.md STE section is missing or differs from the canonical block');
      if (fix) {
        agents = expected.endsWith(String.fromCharCode(10)) ? expected : expected + String.fromCharCode(10);
        write('AGENTS.md', agents);
      }
    }
  }
  if (read('.ste-dictionary.yaml') !== DICTIONARY) {
    findings.push('.ste-dictionary.yaml is missing or differs from the canonical dictionary');
    if (fix) write('.ste-dictionary.yaml', DICTIONARY);
  }
  if (read('scripts/check-ste.js') !== STE_CHECKER) {
    findings.push('scripts/check-ste.js is missing or differs from the canonical checker');
    if (fix) write('scripts/check-ste.js', STE_CHECKER);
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
    } catch { findings.push('package.json is not valid JSON'); }
  }
  if (fix) {
    const remaining = [];
    const currentAgents = read('AGENTS.md') || '';
    if (!currentAgents.includes(START) || !currentAgents.includes(END)) remaining.push('AGENTS.md STE section');
    if (read('.ste-dictionary.yaml') === null) remaining.push('.ste-dictionary.yaml');
    if (read('scripts/check-ste.js') !== STE_CHECKER) remaining.push('scripts/check-ste.js');
    for (const [name, expected] of Object.entries(POINTERS)) if (read(name) !== expected) remaining.push(name);
    try {
      const data = JSON.parse(read('package.json'));
      for (const [name, command] of Object.entries(SCRIPTS)) if (data.scripts?.[name] !== command) remaining.push('package.json:' + name);
    } catch { remaining.push('package.json'); }
    if (remaining.length) { console.error('Repair incomplete: ' + remaining.join(', ')); process.exitCode = 1; }
    else console.log('AI directive governance files repaired.');
    return;
  }
  if (findings.length) {
    for (const item of findings) console.error('FAIL: ' + item);
    console.error('AI directive check: ' + findings.length + ' finding(s)');
    process.exitCode = 1;
  } else console.log('AI directive check: all required files and pointers match.');
}
main();
