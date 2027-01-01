#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ART = [
  '   ▄▄▄▄▄▄  ▄▄     ▄▄ ▄▄▄▄▄▄▄ ▄▄▄    ▄▄ ',
  '  ██╔═══██╗██║    ██║██╔════╝████╗  ██║',
  '  ██║   ██║██║ █╗ ██║█████╗  ██╔██╗ ██║',
  '  ██║▄▄ ██║██║███╗██║██╔══╝  ██║╚██╗██║',
  '  ╚██████╔╝╚███╔███╔╝███████╗██║ ╚████║',
  '   ╚══▀▀═╝  ╚══╝╚══╝ ╚══════╝╚═╝  ╚═══╝',
];
const { loadTheme } = require(path.join(__dirname, 'qwen-entry-themes.js'));

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

function rgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function ansi(hex) {
  const [r, g, b] = rgb(hex);
  return `\x1b[38;2;${r};${g};${b}m`;
}

let currentTheme = null;
let GRADIENT_START = [0, 0, 0];
let GRADIENT_END = [0, 0, 0];
let DIM = '';
let SECONDARY = '';
let BORDER = '';
let FOREGROUND = '';

function applyPalette(theme) {
  currentTheme = theme;
  GRADIENT_START = rgb(theme.gradientStart);
  GRADIENT_END = rgb(theme.gradientEnd);
  DIM = ansi(theme.dim);
  SECONDARY = ansi(theme.secondary);
  BORDER = ansi(theme.border);
  FOREGROUND = ansi(theme.foreground);
}

applyPalette(loadTheme());
const LABEL_WIDTH = 9;
const MIN_RIGHT_WIDTH = 38;
const MARGIN_X = 2;
const LOGO_GAP = 3;
const HOME = os.homedir();
const QWEN_HOME = process.env.QWEN_HOME || path.join(HOME, '.qwen');
const CWD = process.cwd();

function qwenVersion() {
  try {
    return execFileSync('qwen', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(path.join(QWEN_HOME, 'settings.json'), 'utf8'));
  } catch {
    return null;
  }
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findModelEntry(settings, modelConfig) {
  const providers = settings.modelProviders || {};
  const name = modelConfig.name;
  const baseUrl = modelConfig.baseUrl;
  for (const entries of Object.values(providers)) {
    if (!Array.isArray(entries)) continue;
    const matching = entries.filter((entry) => entry && (entry.id === name || entry.name === name));
    if (matching.length === 0) continue;
    const byUrl = matching.find((entry) => !baseUrl || !entry.baseUrl || entry.baseUrl === baseUrl);
    return byUrl || matching[0];
  }
  return null;
}

function modelText(settings, modelConfig, entry) {
  if (entry && typeof entry.name === 'string' && entry.name.trim()) {
    return entry.name.trim();
  }
  return modelConfig.name || '';
}

function authText(settings, modelConfig, entry) {
  const selected = settings.security && settings.security.auth && settings.security.auth.selectedType;
  const baseUrl = (modelConfig && modelConfig.baseUrl) || (entry && entry.baseUrl) || '';
  const envKey = (entry && entry.envKey) || '';

  if (selected === 'qwen-subscription') return 'Qwen Subscription';
  if (selected === 'qwen-oauth') return 'Qwen OAuth';

  const metadata = settings.providerMetadata || {};
  for (const [id, info] of Object.entries(metadata)) {
    if (info && info.baseUrl && baseUrl && info.baseUrl === baseUrl) {
      const suffix = id.replace(/^qwencloud-/, '');
      const label = suffix
        .split('-')
        .filter(Boolean)
        .map((word) => word[0].toUpperCase() + word.slice(1))
        .join(' ');
      if (label) return label;
    }
  }

  const known = [
    [/token-plan/i, 'Token Plan'],
    [/coding-plan/i, 'Coding Plan'],
    [/openrouter\.ai/i, 'OpenRouter'],
    [/requesty\.ai/i, 'Requesty'],
    [/api\.deepseek\.com/i, 'DeepSeek API Key'],
    [/api\.x\.ai/i, 'Grok (xAI) API Key'],
    [/minimax/i, 'MiniMax API Key'],
    [/api\.z\.ai/i, 'Z.AI API Key'],
    [/moonshot\.(ai|cn)/i, 'Kimi (Moonshot AI) API Key'],
    [/modelscope/i, 'ModelScope API Key'],
    [/dashscope|aliyuncs/i, 'Standard API Key'],
    [/qwencloudapi\.com/i, 'Standard API Key'],
  ];
  for (const [pattern, label] of known) {
    if (pattern.test(baseUrl) || pattern.test(envKey)) return label;
  }
  if (selected === 'openai' || envKey) return 'API Key';
  return '';
}

function displayPath(filePath) {
  const relative = path.relative(CWD, filePath);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/');
  }
  if (filePath === HOME) return '~';
  if (filePath.startsWith(HOME + path.sep)) {
    return '~/' + filePath.slice(HOME.length + 1).split(path.sep).join('/');
  }
  return filePath;
}

function contextFiles(settings) {
  const configured = settings.context && settings.context.fileName;
  const names = Array.isArray(configured)
    ? configured
    : typeof configured === 'string'
      ? [configured]
      : ['QWEN.md', 'AGENTS.md', 'QWEN.local.md'];

  const found = [];
  const seen = new Set();
  const add = (filePath) => {
    if (seen.has(filePath) || !isFile(filePath)) return;
    seen.add(filePath);
    found.push(filePath);
  };

  for (const name of names) add(path.join(CWD, name));
  for (const name of names) add(path.join(QWEN_HOME, name));
  add(path.join(QWEN_HOME, 'output-language.md'));
  return found;
}

const VERSION = qwenVersion();
const CWD_DISPLAY = displayPath(CWD);
let MODEL = '';
let AUTH = '';
let CONTEXT_FILES = [];

function refreshBannerState() {
  const nextSettings = readSettings();
  if (!nextSettings || typeof nextSettings !== 'object') return false;
  const modelConfig = nextSettings.model && typeof nextSettings.model === 'object' ? nextSettings.model : {};
  const entry = findModelEntry(nextSettings, modelConfig);
  const nextModel = modelText(nextSettings, modelConfig, entry);
  const nextAuth = authText(nextSettings, modelConfig, entry);
  const nextContext = contextFiles(nextSettings).map(displayPath);
  const changed = nextModel !== MODEL ||
    nextAuth !== AUTH ||
    JSON.stringify(nextContext) !== JSON.stringify(CONTEXT_FILES);
  if (changed) {
    MODEL = nextModel;
    AUTH = nextAuth;
    CONTEXT_FILES = nextContext;
  }
  return changed;
}

refreshBannerState();

function gradient(text) {
  const chars = [...text];
  const last = Math.max(1, chars.length - 1);
  return chars
    .map((ch, i) => {
      const t = i / last;
      const r = Math.round(GRADIENT_START[0] + (GRADIENT_END[0] - GRADIENT_START[0]) * t);
      const g = Math.round(GRADIENT_START[1] + (GRADIENT_END[1] - GRADIENT_START[1]) * t);
      const b = Math.round(GRADIENT_START[2] + (GRADIENT_END[2] - GRADIENT_START[2]) * t);
      return `\x1b[38;2;${r};${g};${b}m${ch}`;
    })
    .join('') + RESET;
}

function truncate(text, width) {
  if (width <= 0) return '';
  const chars = [...text];
  if (chars.length <= width) return text;
  return chars.slice(0, width).join('');
}

function label(name) {
  return DIM + name.padEnd(LABEL_WIDTH) + RESET;
}

const LOGO_GAP_COUNT = Math.max(...ART.map((line) => [...line].length));

function buildLogoLines() {
  return ART.map((line) => {
    const visible = [...line].length;
    return gradient(line) + ' '.repeat(Math.max(0, LOGO_GAP_COUNT - visible));
  });
}

function buildInfoLines(rightWidth) {
  const valueWidth = Math.max(8, rightWidth - LABEL_WIDTH);
  const versionLabel = VERSION ? `v${VERSION}` : '';

  const title = BOLD + FOREGROUND + 'Qwen Code' + RESET + (versionLabel ? DIM + '  ' + versionLabel + RESET : '');
  const dividerWidth = Math.max(0, Math.min(rightWidth, 44));
  const divider = dividerWidth > 0 ? BORDER + '─'.repeat(dividerWidth) + RESET : '';

  const hint = '  /model';
  const modelFitsHint = MODEL.length + hint.length <= valueWidth;
  const modelLine = label('model') + FOREGROUND + truncate(MODEL, valueWidth) + RESET +
    (modelFitsHint ? DIM + hint + RESET : '');

  const authLine = AUTH
    ? label('auth') + SECONDARY + truncate(AUTH, valueWidth) + RESET
    : label('auth') + SECONDARY + RESET;

  const cwdLine = label('cwd') + DIM + truncate(CWD_DISPLAY, valueWidth) + RESET;

  const summary = truncate(CONTEXT_FILES.join(' · '), Math.max(6, valueWidth - 2));
  const contextLine = label('context') + SECONDARY + summary + RESET + DIM + ' ▸' + RESET;

  return [title, divider, modelLine, authLine, cwdLine, contextLine];
}

function draw() {
  const cols = process.stdout.columns || 120;
  const rows = process.stdout.rows || 8;
  const available = Math.max(0, cols - MARGIN_X * 2);
  const showLogo = available >= LOGO_GAP_COUNT + LOGO_GAP + MIN_RIGHT_WIDTH;
  const rightWidth = showLogo ? available - LOGO_GAP_COUNT - LOGO_GAP : available;
  const infoLines = buildInfoLines(rightWidth);

  let contentLines;
  let blockWidth;
  if (showLogo) {
    const gap = ' '.repeat(LOGO_GAP);
    const logoLines = buildLogoLines();
    contentLines = infoLines.map((info, i) => logoLines[i] + gap + info);
    blockWidth = LOGO_GAP_COUNT + LOGO_GAP + rightWidth;
  } else {
    contentLines = infoLines;
    blockWidth = rightWidth;
  }

  const pad = Math.max(0, Math.floor((cols - blockWidth) / 2));
  const top = Math.max(0, Math.floor((rows - infoLines.length) / 2));
  const rowsOut = [];
  for (let i = 0; i < top; i++) rowsOut.push('');
  for (const line of contentLines) rowsOut.push(' '.repeat(pad) + line);
  process.stdout.write('\x1b[2J\x1b[H' + rowsOut.join('\r\n'));
}

function cleanup() {
  try {
    process.stdout.write('\x1b[?25h');
  } catch {
    // ignore terminal write errors during shutdown.
  }
}

process.stdout.write('\x1b[?25l');
process.stdout.on('resize', draw);
process.on('SIGWINCH', draw);
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('exit', cleanup);

draw();
setInterval(() => {
  let redraw = false;
  const theme = loadTheme();
  if (!currentTheme || theme.name !== currentTheme.name) {
    applyPalette(theme);
    redraw = true;
  }
  if (refreshBannerState()) redraw = true;
  if (redraw) draw();
}, 250);
