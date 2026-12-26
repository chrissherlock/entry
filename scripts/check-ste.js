#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DICTIONARY_PATH = path.join(ROOT, '.ste-dictionary.yaml');
const DEFAULT_DIRS = ['docs', 'devdocs', 'manual', 'public/manual'];
const PROCEDURE_START = /^(?:(?:\d+[.)]|[-*+])\s+)?(?:click|select|enter|type|open|close|choose|press|save|submit|create|delete|remove|add|go|return|run|use|set|clear|upload|download|install|start|stop|approve|post|match|reconcile|release|reverse|void|check|read|write|copy|paste|sign in|sign out|log in|log out|do not|never|always|make sure)\b/i;
const escapePattern = value => value.replace(/[.*+?^$|()[\]{}\\]/g, '\\$&');

function readDictionary() {
  if (!fs.existsSync(DICTIONARY_PATH)) throw new Error('Missing .ste-dictionary.yaml');
  const result = { replacements: {}, banned: [] };
  let section = '';
  for (const raw of fs.readFileSync(DICTIONARY_PATH, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (!raw.startsWith(' ') && line.endsWith(':')) {
      section = line.slice(0, -1);
      continue;
    }
    if (section === 'replacements') {
      const match = line.match(/^("?[^:"]+"?|[^:]+):\s*(.+)$/);
      if (match) result.replacements[match[1].replace(/^"|"$/g, '').toLowerCase()] = match[2].replace(/^"|"$/g, '');
    } else if (section === 'banned_in_user_copy' && line.startsWith('- ')) {
      result.banned.push(line.slice(2).replace(/^"|"$/g, '').toLowerCase());
    }
  }
  return result;
}

function stripProtected(source) {
  return source
    .replace(/^---\s*[\s\S]*?\n---\s*$/m, '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\`\`\`[\s\S]*?^\`\`\`\s*$/gm, ' ')
    .replace(/^~~~[\s\S]*?^~~~\s*$/gm, ' ')
    .replace(/\`[^\`]*\`/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/^\s{0,3}#{1,6}\s+.*$/gm, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*>\s?/gm, '');
}

function wordCount(value) {
  return (value.match(/[A-Za-z0-9]+(?:['’][A-Za-z]+)?(?:-[A-Za-z0-9]+)*/g) || []).length;
}

function sentences(value) {
  return value.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map(item => item.trim()).filter(Boolean);
}

function inspectFile(file, dictionary) {
  const source = stripProtected(fs.readFileSync(file, 'utf8'));
  const findings = [];
  const lines = source.split(/\r?\n/);
  let paragraph = [];
  let firstLine = 1;
  const flush = () => {
    const value = paragraph.join(' ').trim();
    paragraph = [];
    if (!value) return;
    const parts = sentences(value);
    if (parts.length > 6) findings.push({ line: firstLine, rule: 'paragraph-sentences', detail: `${parts.length} sentences (maximum 6)` });
    for (const sentence of parts) {
      const procedural = PROCEDURE_START.test(sentence);
      const limit = procedural ? 20 : 25;
      const words = wordCount(sentence);
      if (words > limit) findings.push({ line: firstLine, rule: procedural ? 'procedural-step-words' : 'descriptive-sentence-words', detail: `${words} words (maximum ${limit})` });
      if (sentence.includes(';')) findings.push({ line: firstLine, rule: 'semicolon', detail: 'Semicolons are not allowed in prose' });
    }
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const isListItem = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line);
    if (!line.trim() || isListItem) {
      flush();
      if (line.trim()) { firstLine = index + 1; paragraph.push(line); flush(); }
      continue;
    }
    if (/^\s*(?:\|.*\||#{1,6}\s)/.test(line)) { flush(); continue; }
    if (!paragraph.length) firstLine = index + 1;
    paragraph.push(line);
  }
  flush();

  for (const [term, replacement] of Object.entries(dictionary.replacements)) {
    const pattern = new RegExp(`\\b${escapePattern(term)}\\b`, 'gi');
    let match;
    while ((match = pattern.exec(source)) !== null) findings.push({ line: source.slice(0, match.index).split('\n').length, rule: 'replacement', detail: `Use "${replacement}" instead of "${term}"` });
  }
  const lower = source.toLowerCase();
  for (const term of dictionary.banned) {
    const pattern = new RegExp(`\\b${escapePattern(term)}\\b`, 'gi');
    let match;
    while ((match = pattern.exec(lower)) !== null) findings.push({ line: lower.slice(0, match.index).split('\n').length, rule: 'banned-term', detail: `"${term}" is not allowed in user copy` });
  }
  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

function collectFiles(args) {
  if (args.length) return args.map(value => path.resolve(ROOT, value));
  const found = [];
  const visit = directory => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && /\.(?:md|mdx|html|txt)$/i.test(entry.name)) found.push(full);
    }
  };
  for (const directory of DEFAULT_DIRS) visit(path.join(ROOT, directory));
  return found;
}

let dictionary;
try { dictionary = readDictionary(); }
catch (error) { console.error(error.message); process.exit(2); }
const files = collectFiles(process.argv.slice(2));
let total = 0;
for (const file of files) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    console.error(`Missing file: ${path.relative(ROOT, file)}`);
    total += 1;
    continue;
  }
  for (const finding of inspectFile(file, dictionary)) {
    console.error(`${path.relative(ROOT, file)}:${finding.line}: [${finding.rule}] ${finding.detail}`);
    total += 1;
  }
}
console.log(`STE check: ${files.length} file(s), ${total} finding(s)`);
process.exitCode = total ? 1 : 0;
