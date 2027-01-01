#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { execFileSync } = require('child_process');
const { loadTheme } = require(path.join(__dirname, 'qwen-entry-themes.js'));

function readArg(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const EVENTS_PATH = readArg('--events', path.join(os.homedir(), '.cache/qwen-entry/events.jsonl'));
const INPUT_PATH = readArg('--input', path.join(os.homedir(), '.cache/qwen-entry/input.jsonl'));
const SESSION = readArg('--session', process.env.QWEN_ENTRY_SESSION || '');

const TOOL_STATUS = {
  run_shell_command: 'Running command',
  grep_search: 'Searching',
  glob: 'Finding files',
  read_file: 'Reading file',
  read_many_files: 'Reading files',
  write_file: 'Writing file',
  edit: 'Editing file',
  list_directory: 'Listing directory',
  ask_user_question: 'Asking a question',
  todo_write: 'Updating plan',
  web_fetch: 'Fetching page',
  web_search: 'Searching web',
  agent: 'Running sub-agent',
  task: 'Running task',
};

// Matches Qwen Code's default dark theme palette.
function fg(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
}

function buildAnsi(theme) {
  return {
    reset: '\x1b[0m',
    dim: fg(theme.dim),
    bold: '\x1b[1m',
    user: fg(theme.accent),
    active: fg(theme.accent),
    done: fg(theme.green),
    warn: fg(theme.warn),
    idle: fg(theme.dim),
  };
}

let currentTheme = null;
let ANSI = null;

function applyThemePalette(theme) {
  currentTheme = theme;
  ANSI = buildAnsi(theme);
}

applyThemePalette(loadTheme());

const transcript = [];
const pendingTools = new Map();
const approvalQueue = [];
const history = [];

let historyPos = 0;
let input = '';
let statusText = 'Ready';
let statusKind = 'idle';
let currentAssistantBlock = null;
let messageHasToolUse = false;
let turnActive = false;
let scrollOffset = 0;
let renderTimer = null;
let eventsOffset = 0;
let eventsRemainder = '';
let conversationEventCount = 0;

function codePointLength(value) {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

function clipLine(value, maxWidth) {
  const chars = [...value];
  if (chars.length <= maxWidth) return value;
  if (maxWidth <= 1) return chars.slice(0, Math.max(0, maxWidth)).join('');
  return chars.slice(0, maxWidth - 1).join('') + '…';
}

function stripControl(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function wrapParagraph(text, width) {
  const clean = stripControl(String(text).replace(/\r\n?/g, '\n')).replace(/\t/g, '  ');
  if (clean === '') return [''];
  const lines = [];
  let current = '';
  for (const word of clean.split(' ')) {
    if (word === '') continue;
    let chars = [...word];
    if (!current) {
      while (chars.length > width) {
        lines.push(chars.slice(0, width).join(''));
        chars = chars.slice(width);
      }
      current = chars.join('');
    } else if (codePointLength(current) + 1 + chars.length <= width) {
      current += ' ' + chars.join('');
    } else {
      lines.push(current);
      while (chars.length > width) {
        lines.push(chars.slice(0, width).join(''));
        chars = chars.slice(width);
      }
      current = chars.join('');
    }
  }
  lines.push(current);
  return lines;
}

function buildTranscriptLines(width) {
  const lines = [];
  const inner = Math.max(10, width - 2);
  for (const block of transcript) {
    const text = String(block.text || '');
    if (!text.trim()) continue;
    if (lines.length > 0) lines.push({ text: '', style: 'plain' });
    const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');
    let first = true;
    for (const paragraph of paragraphs) {
      for (const segment of wrapParagraph(paragraph, inner)) {
        if (block.role === 'user') {
          lines.push({ text: (first ? '› ' : '  ') + segment, style: 'user' });
        } else {
          lines.push({ text: '  ' + segment, style: 'assistant' });
        }
        first = false;
      }
    }
  }
  return lines;
}

function summarizeInput(inputValue) {
  if (inputValue == null) return '';
  if (typeof inputValue === 'string') return inputValue;
  if (typeof inputValue === 'object') {
    for (const key of ['command', 'description', 'file_path', 'path', 'pattern', 'url', 'question']) {
      if (typeof inputValue[key] === 'string' && inputValue[key]) return inputValue[key];
    }
    try {
      return JSON.stringify(inputValue);
    } catch {
      return '';
    }
  }
  return String(inputValue);
}

function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    render();
  }, 25);
}

function render() {
  const width = Math.max(24, process.stdout.columns || 80);
  const height = Math.max(6, process.stdout.rows || 24);
  const safeWidth = Math.max(16, width - 1);
  const regionHeight = height - 3;

  const lines = buildTranscriptLines(safeWidth);
  const maxScroll = Math.max(0, lines.length - regionHeight);
  if (scrollOffset > maxScroll) scrollOffset = maxScroll;
  if (scrollOffset < 0) scrollOffset = 0;
  const end = lines.length - scrollOffset;
  const start = Math.max(0, end - regionHeight);
  const visible = lines.slice(start, end);

  const rowsOut = [];
  for (let i = 0; i < regionHeight; i++) {
    const line = visible[i];
    if (!line) {
      rowsOut.push('');
    } else if (line.style === 'user') {
      rowsOut.push(ANSI.user + clipLine(line.text, safeWidth) + ANSI.reset);
    } else {
      rowsOut.push(clipLine(line.text, safeWidth));
    }
  }
  rowsOut.push(ANSI.dim + '─'.repeat(safeWidth) + ANSI.reset);

  const approval = approvalQueue[0] || null;
  let statusRow;
  let inputRow;
  let cursorCol;

  if (approval) {
    const summary = clipLine(stripControl(summarizeInput(approval.input)).replace(/\s+/g, ' '), 80);
    const label = `⚠ Allow ${approval.toolName}?${summary ? ` ${summary}` : ''}`;
    statusRow = ANSI.warn + clipLine(label, safeWidth) + ANSI.reset;
    inputRow = ANSI.bold + '  [y] allow    [n] deny' + ANSI.reset;
    cursorCol = 3;
  } else {
    let prefix = '●';
    let style = ANSI.active;
    if (statusKind === 'done') {
      prefix = '✓';
      style = ANSI.done;
    } else if (statusKind === 'warn') {
      prefix = '⚠';
      style = ANSI.warn;
    } else if (statusKind === 'idle') {
      prefix = '○';
      style = ANSI.idle;
    }
    statusRow = style + clipLine(`${prefix} ${statusText}`, safeWidth) + ANSI.reset;

    const prompt = '> ';
    const available = Math.max(4, safeWidth - prompt.length);
    const inputChars = [...input];
    const shown = inputChars.length > available
      ? inputChars.slice(inputChars.length - available).join('')
      : input;
    inputRow = ANSI.user + prompt + ANSI.reset + shown;
    cursorCol = Math.min(width, 1 + prompt.length + codePointLength(shown));
  }

  rowsOut.push(statusRow);
  rowsOut.push(inputRow);

  let out = '\x1b[H';
  for (let i = 0; i < rowsOut.length; i++) {
    out += rowsOut[i] + '\x1b[K';
    if (i < rowsOut.length - 1) out += '\r\n';
  }
  out += `\x1b[${height};${Math.max(1, cursorCol)}H`;
  process.stdout.write(out);
}

function setStatus(text, kind = 'active') {
  statusText = text;
  statusKind = kind;
  scheduleRender();
}

function clearTranscript() {
  transcript.length = 0;
  currentAssistantBlock = null;
  pendingTools.clear();
  messageHasToolUse = false;
  scrollOffset = 0;
  scheduleRender();
}

function addBlock(role, text) {
  if (!text) return;
  transcript.push({ role, text: String(text) });
  if (role === 'user') scrollOffset = 0;
}

function appendUserBlock(text) {
  const value = String(text);
  const last = transcript[transcript.length - 1];
  if (last && last.role === 'user' && String(last.text).trim() === value.trim()) return;
  addBlock('user', value);
}

function qwenWindowTarget() {
  if (!SESSION) return null;
  try {
    const out = execFileSync(
      'tmux',
      ['list-windows', '-t', `=${SESSION}`, '-F', '#{window_index}\t#{window_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    for (const line of out.split('\n')) {
      const [index, name] = line.split('\t');
      if (name === 'Qwen TUI') return `=${SESSION}:${index}`;
    }
  } catch {
    return null;
  }
  return null;
}

function contentRows(rows) {
  const clean = rows.map((row) => String(row).replace(/\s+$/, ''));
  let prompt = -1;
  for (let i = clean.length - 1; i >= Math.max(0, clean.length - 10); i--) {
    if (/^\s*>\s/.test(clean[i])) {
      prompt = i;
      break;
    }
  }
  let end = clean.length;
  if (prompt >= 0) {
    for (let i = prompt - 1; i >= 0; i--) {
      if (/^\s*(?:─|-){20,}\s*$/.test(clean[i])) {
        end = i;
        break;
      }
    }
  } else {
    end = Math.max(0, clean.length - 4);
  }
  const content = clean.slice(0, end);
  while (content.length && content[content.length - 1] === '') content.pop();
  return content;
}

function captureQwenRows() {
  const target = qwenWindowTarget();
  if (!target) return null;
  try {
    const out = execFileSync('tmux', ['capture-pane', '-p', '-t', target], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return contentRows(out.split('\n'));
  } catch {
    return null;
  }
}

function extractBoxOutput(rows) {
  let best = null;
  for (let top = 0; top < rows.length; top++) {
    const line = rows[top];
    let left = -1;
    let leftChar = '';
    for (const ch of ['╭', '┌']) {
      const idx = line.indexOf(ch);
      if (idx >= 0 && (left < 0 || idx < left)) {
        left = idx;
        leftChar = ch;
      }
    }
    if (left < 0) continue;
    const rightChar = leftChar === '╭' ? '╮' : '┐';
    const right = line.indexOf(rightChar, left + 1);
    if (right <= left) continue;
    const bottomLeft = leftChar === '╭' ? '╰' : '└';
    const bottomRight = leftChar === '╭' ? '╯' : '┘';
    for (let bottom = top + 1; bottom < rows.length; bottom++) {
      const row = rows[bottom];
      if (row[left] === bottomLeft && row[right] === bottomRight) {
        const height = bottom - top;
        if (height >= 2 && (!best || height >= best.height)) {
          const lines = [];
          for (let r = top + 1; r < bottom; r++) {
            const seg = rows[r].slice(left + 1, right).replace(/^ /, '').replace(/\s+$/, '');
            lines.push(seg);
          }
          best = { height, lines };
        }
      }
    }
  }
  if (!best) return null;
  const lines = best.lines;
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.length ? lines : null;
}

function extractInlineOutput(before, after) {
  if (!Array.isArray(after)) return null;
  const base = Array.isArray(before) ? before : [];
  const max = Math.min(base.length, after.length);
  let overlap = 0;
  for (let len = max; len > 0; len--) {
    let ok = true;
    for (let i = 0; i < len; i++) {
      if (base[base.length - len + i] !== after[i]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      overlap = len;
      break;
    }
  }
  const lines = after.slice(overlap).map((line) => line.replace(/\s+$/, ''));
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.length ? lines : null;
}

function rowsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function scheduleSlashCapture(baseline, eventMark) {
  let attempts = 0;
  let last = null;
  const tick = () => {
    if (conversationEventCount !== eventMark) return;
    const after = captureQwenRows();
    if (after) {
      const box = extractBoxOutput(after);
      const changed = !rowsEqual(after, baseline || []);
      const stable = last !== null && rowsEqual(after, last);
      if ((box || changed) && (stable || attempts >= 4)) {
        const lines = box || extractInlineOutput(baseline, after);
        if (lines && lines.length) addBlock('assistant', lines.join('\n'));
        if (box) {
          const target = qwenWindowTarget();
          if (target) {
            try {
              execFileSync('tmux', ['send-keys', '-t', target, 'Escape'], { stdio: 'ignore' });
            } catch {
              // Ignore if the hidden TUI has already closed the dialog.
            }
          }
        }
        turnActive = false;
        setStatus('Done', 'done');
        return;
      }
      last = after;
    }
    attempts++;
    if (attempts < 12) {
      setTimeout(tick, 120);
    } else {
      turnActive = false;
      setStatus('Ready', 'idle');
    }
  };
  setTimeout(tick, 200);
}

function describeTools() {
  const names = [...new Set(pendingTools.values())];
  if (names.length === 0) return 'Thinking…';
  if (names.length === 1) {
    return `${TOOL_STATUS[names[0]] || `Running ${names[0]}`}…`;
  }
  const labels = names.map((name) => TOOL_STATUS[name] || name);
  return `Running ${names.length} tools: ${labels.join(', ')}…`;
}

function queueApproval(requestId, toolName, inputValue) {
  if (approvalQueue.some((item) => item.requestId === requestId)) return;
  approvalQueue.push({ requestId, toolName, input: inputValue });
  scheduleRender();
}

function respondApproval(allowed) {
  const approval = approvalQueue.shift();
  if (!approval) return;
  try {
    fs.appendFileSync(
      INPUT_PATH,
      JSON.stringify({ type: 'confirmation_response', request_id: approval.requestId, allowed }) + '\n'
    );
  } catch {
    // Keep the UI alive if the input file is unavailable.
  }
  if (allowed) {
    setStatus(describeTools());
  } else {
    setStatus('Thinking…');
  }
}

function handleEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'user' || ev.type === 'assistant' || ev.type === 'stream_event' || ev.type === 'result') {
    conversationEventCount++;
  }
  if (ev.type === 'user') {
    const content = ev.message && ev.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && block.type === 'text' && typeof block.text === 'string') {
          appendUserBlock(block.text);
          turnActive = true;
          currentAssistantBlock = null;
          pendingTools.clear();
          messageHasToolUse = false;
          setStatus('Thinking…');
        } else if (block && block.type === 'tool_result') {
          if (block.tool_use_id) pendingTools.delete(block.tool_use_id);
          if (pendingTools.size > 0) {
            setStatus(describeTools());
          } else if (turnActive) {
            setStatus('Thinking…');
          }
        }
      }
    }
  } else if (ev.type === 'stream_event') {
    const event = ev.event || {};
    if (event.type === 'message_start') {
      currentAssistantBlock = null;
      messageHasToolUse = false;
      if (turnActive) setStatus('Thinking…');
    } else if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block && block.type === 'tool_use' && block.id && block.name) {
        pendingTools.set(block.id, block.name);
        messageHasToolUse = true;
        setStatus(describeTools());
      }
    } else if (event.type === 'content_block_delta') {
      const delta = event.delta;
      if (delta && delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        if (!currentAssistantBlock) {
          currentAssistantBlock = { role: 'assistant', text: '' };
          transcript.push(currentAssistantBlock);
        }
        currentAssistantBlock.text += delta.text;
        if (turnActive) setStatus('Writing response…');
      }
    } else if (event.type === 'message_stop') {
      if (turnActive && !messageHasToolUse && pendingTools.size === 0) {
        turnActive = false;
        setStatus('Done', 'done');
      }
    }
  } else if (ev.type === 'assistant') {
    const content = ev.message && ev.message.content;
    if (Array.isArray(content)) {
      const toolUses = content.filter((block) => block && block.type === 'tool_use');
      if (toolUses.length > 0) {
        for (const toolUse of toolUses) {
          if (toolUse.id && toolUse.name) pendingTools.set(toolUse.id, toolUse.name);
        }
        messageHasToolUse = true;
        setStatus(describeTools());
      }
      const text = content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('');
      if (text) {
        const last = transcript[transcript.length - 1];
        if (!last || last.role !== 'assistant' || !last.text.includes(text)) {
          if (!(last && last === currentAssistantBlock)) {
            transcript.push({ role: 'assistant', text });
          }
        }
      }
    }
  } else if (ev.type === 'control_request') {
    const request = ev.request;
    if (request && request.subtype === 'can_use_tool' && typeof ev.request_id === 'string') {
      queueApproval(ev.request_id, request.tool_name || 'tool', request.input);
    }
  }
  scheduleRender();
}

function pollEvents() {
  let stat;
  try {
    stat = fs.statSync(EVENTS_PATH);
  } catch {
    return;
  }
  if (stat.size < eventsOffset) {
    eventsOffset = 0;
    eventsRemainder = '';
  }
  if (stat.size <= eventsOffset) return;

  let fd;
  try {
    fd = fs.openSync(EVENTS_PATH, 'r');
    const length = stat.size - eventsOffset;
    const buffer = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buffer, 0, length, eventsOffset);
    eventsOffset += read;
    const chunk = eventsRemainder + buffer.subarray(0, read).toString('utf8');
    const lines = chunk.split('\n');
    eventsRemainder = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        handleEvent(JSON.parse(trimmed));
      } catch {
        // Ignore malformed or partial event lines.
      }
    }
  } catch {
    // Keep polling if the file is temporarily unavailable.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function writeInputCommand(command) {
  fs.appendFileSync(INPUT_PATH, JSON.stringify(command) + '\n');
}

function submitInput() {
  const text = input.trim();
  if (!text) return;
  const isSlash = text.startsWith('/');
  const commandName = isSlash ? text.slice(1).split(/\s+/)[0].toLowerCase() : '';
  let baseline = null;
  let eventMark = conversationEventCount;
  if (isSlash) {
    appendUserBlock(text);
    baseline = captureQwenRows();
    eventMark = conversationEventCount;
  }
  try {
    writeInputCommand({ type: 'submit', text });
  } catch (error) {
    setStatus(`Input error: ${error.message}`, 'warn');
    return;
  }
  if (commandName === 'clear' || commandName === 'reset' || commandName === 'new') {
    clearTranscript();
  }
  history.push(text);
  historyPos = history.length;
  input = '';
  turnActive = true;
  currentAssistantBlock = null;
  pendingTools.clear();
  messageHasToolUse = false;
  scrollOffset = 0;
  setStatus(isSlash ? 'Running command…' : 'Thinking…');
  if (isSlash) scheduleSlashCapture(baseline, eventMark);
}

function handleSpecialKey(sequence) {
  if (approvalQueue.length > 0) return;
  if (sequence === '\x1b[5~') {
    scrollOffset += Math.max(1, (process.stdout.rows || 24) - 4);
    scheduleRender();
  } else if (sequence === '\x1b[6~') {
    scrollOffset = Math.max(0, scrollOffset - Math.max(1, (process.stdout.rows || 24) - 4));
    scheduleRender();
  } else if (sequence === '\x1b[A') {
    if (history.length > 0 && historyPos > 0) {
      historyPos--;
      input = history[historyPos];
      scheduleRender();
    }
  } else if (sequence === '\x1b[B') {
    if (historyPos < history.length - 1) {
      historyPos++;
      input = history[historyPos];
    } else {
      historyPos = history.length;
      input = '';
    }
    scheduleRender();
  }
}

function handleKeys(data) {
  let i = 0;
  while (i < data.length) {
    const ch = data[i];
    if (ch === '\x1b') {
      if (data[i + 1] === '[') {
        let j = i + 2;
        while (j < data.length && !/[A-Za-z~]/.test(data[j])) j++;
        const sequence = data.slice(i, Math.min(j + 1, data.length));
        if (approvalQueue.length > 0) {
          if (sequence === '\x1b') respondApproval(false);
        } else {
          handleSpecialKey(sequence);
        }
        i = Math.min(j + 1, data.length);
        continue;
      }
      if (approvalQueue.length > 0) {
        respondApproval(false);
        i++;
        continue;
      }
      cancelActiveTurn();
      i++;
      continue;
    }

    if (approvalQueue.length > 0) {
      if (ch === 'y' || ch === 'Y') respondApproval(true);
      else if (ch === 'n' || ch === 'N' || ch === '\r' || ch === '\n' || ch === '\x03') respondApproval(false);
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      submitInput();
      i++;
      continue;
    }
    if (ch === '\x7f' || ch === '\b') {
      input = [...input].slice(0, -1).join('');
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x0c') {
      clearTranscript();
      i++;
      continue;
    }
    if (ch === '\x03') {
      if (input !== '') {
        input = '';
        historyPos = history.length;
        scheduleRender();
      } else if (turnActive || pendingTools.size > 0) {
        cancelActiveTurn();
      }
      i++;
      continue;
    }
    if (ch === '\x19') {
      scrollOffset += 3;
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x05') {
      scrollOffset = Math.max(0, scrollOffset - 3);
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x15') {
      input = '';
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x17') {
      input = input.replace(/\S+\s*$/, '');
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x04') {
      if (input === '') {
        cleanup();
        killSession();
        process.exit(0);
      }
      i++;
      continue;
    }
    if (ch >= ' ' && ch !== '\x7f') {
      input += ch;
      scheduleRender();
    }
    i++;
  }
}

function cancelActiveTurn() {
  if (!SESSION) {
    setStatus('Cancel unavailable: session unknown', 'warn');
    return;
  }
  let target = null;
  try {
    const out = execFileSync(
      'tmux',
      ['list-windows', '-t', `=${SESSION}`, '-F', '#{window_index}\t#{window_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    for (const line of out.split('\n')) {
      const [index, name] = line.split('\t');
      if (name === 'Qwen TUI') {
        target = `=${SESSION}:${index}`;
        break;
      }
    }
  } catch {
    target = null;
  }
  if (!target) {
    setStatus('Cancel failed: Qwen TUI window not found', 'warn');
    return;
  }
  try {
    execFileSync('tmux', ['send-keys', '-t', target, 'Escape'], { stdio: 'ignore' });
  } catch (error) {
    setStatus(`Cancel failed: ${error.message}`, 'warn');
    return;
  }
  pendingTools.clear();
  messageHasToolUse = false;
  turnActive = false;
  setStatus('Cancelled', 'warn');
}

function killSession() {
  if (!SESSION) return;
  try {
    execFileSync('tmux', ['kill-session', '-t', `=${SESSION}`], { stdio: 'ignore' });
  } catch {
    // Ignore if tmux or the session is already gone.
  }
}

function cleanup() {
  try {
    process.stdin.setRawMode(false);
  } catch {
    // stdin may already be closed.
  }
  try {
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  } catch {
    // ignore terminal write errors during shutdown.
  }
}

const decoder = new StringDecoder('utf8');

process.stdout.write('\x1b[?1049h\x1b[?25l');
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('data', (chunk) => handleKeys(decoder.write(chunk)));
process.stdout.on('resize', scheduleRender);
process.on('SIGWINCH', scheduleRender);
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('exit', cleanup);

setInterval(pollEvents, 50);
setInterval(() => {
  const theme = loadTheme();
  if (!currentTheme || theme.name !== currentTheme.name) {
    applyThemePalette(theme);
    scheduleRender();
  }
}, 250);
pollEvents();
scheduleRender();
