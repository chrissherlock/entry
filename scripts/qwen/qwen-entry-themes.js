#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const THEMES = [
  {
    name: 'Midnight',
    surface: '#242428',
    gray: '#A0A0A6',
    accent: '#8B7CF6',
    border: '#3A3A3F',
    red: '#CF6670',
    foreground: '#ECECEF',
    secondary: '#A1A1AA',
    dim: '#71717A',
    green: '#5FA870',
    warn: '#C9A24B',
    gradientStart: '#A594E8',
    gradientEnd: '#C4B5FD',
  },
  {
    name: 'Nord',
    surface: '#2E3440',
    gray: '#D8DEE9',
    accent: '#88C0D0',
    border: '#4C566A',
    red: '#BF616A',
    foreground: '#ECEFF4',
    secondary: '#B8C5D6',
    dim: '#7B88A1',
    green: '#A3BE8C',
    warn: '#EBCB8B',
    gradientStart: '#81A1C1',
    gradientEnd: '#88C0D0',
  },
  {
    name: 'Gruvbox',
    surface: '#282828',
    gray: '#D5C4A1',
    accent: '#FABD2F',
    border: '#504945',
    red: '#FB4934',
    foreground: '#EBDBB2',
    secondary: '#BDAE93',
    dim: '#928374',
    green: '#B8BB26',
    warn: '#FE8019',
    gradientStart: '#D79921',
    gradientEnd: '#FABD2F',
  },
  {
    name: 'Ocean',
    surface: '#10232E',
    gray: '#A8C7D8',
    accent: '#38BDF8',
    border: '#24475A',
    red: '#FB7185',
    foreground: '#E6F4F9',
    secondary: '#9FC4D4',
    dim: '#5F8496',
    green: '#34D399',
    warn: '#FBBF24',
    gradientStart: '#22D3EE',
    gradientEnd: '#7DD3FC',
  },
  {
    name: 'Forest',
    surface: '#16241E',
    gray: '#A7C7B4',
    accent: '#6EE7B7',
    border: '#2E4A3C',
    red: '#F87171',
    foreground: '#E8F5EE',
    secondary: '#9DC4AD',
    dim: '#5F8A72',
    green: '#86EFAC',
    warn: '#FCD34D',
    gradientStart: '#34D399',
    gradientEnd: '#A7F3D0',
  },
  {
    name: 'Rose',
    surface: '#2A1B22',
    gray: '#E4BECA',
    accent: '#F472B6',
    border: '#533340',
    red: '#FB7185',
    foreground: '#FBEAF2',
    secondary: '#E0A8C0',
    dim: '#A1708A',
    green: '#6EE7B7',
    warn: '#FCD34D',
    gradientStart: '#F472B6',
    gradientEnd: '#FBCFE8',
  },
  {
    name: 'Mono',
    surface: '#1E1E1E',
    gray: '#BDBDBD',
    accent: '#E5E5E5',
    border: '#3F3F46',
    red: '#F87171',
    foreground: '#F5F5F5',
    secondary: '#A1A1AA',
    dim: '#7A7A83',
    green: '#86EFAC',
    warn: '#FCD34D',
    gradientStart: '#A1A1AA',
    gradientEnd: '#F4F4F5',
  },
];

const BY_NAME = new Map(THEMES.map((theme) => [theme.name.toLowerCase(), theme]));
const DEFAULT_NAME = 'midnight';

function readArg(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

function themeFilePath() {
  if (process.env.QWEN_ENTRY_THEME_FILE) return process.env.QWEN_ENTRY_THEME_FILE;
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'qwen-ui', 'theme');
}

function themeReadPaths() {
  const paths = [];
  if (process.env.QWEN_ENTRY_THEME_FILE) {
    paths.push(process.env.QWEN_ENTRY_THEME_FILE);
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    paths.push(path.join(configHome, 'qwen-ui', 'theme'));
    paths.push(path.join(os.homedir(), '.cache/qwen-entry/theme'));
  }
  return paths;
}

function getTheme(name) {
  return BY_NAME.get(String(name || '').trim().toLowerCase()) || BY_NAME.get(DEFAULT_NAME);
}

function loadTheme() {
  for (const file of themeReadPaths()) {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (raw) return getTheme(raw);
    } catch {
      // Try the next candidate path.
    }
  }
  return getTheme(DEFAULT_NAME);
}

function shellSingle(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function tmuxArg(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/#/g, '##') + '"';
}

function installMenu() {
  const session = readArg('--session', process.env.QWEN_ENTRY_SESSION || 'qwen-entry');
  const launcher = readArg('--launcher', '');
  if (!session || !launcher) process.exit(1);
  const current = loadTheme();
  const args = [
    'bind-key',
    '-T',
    'root',
    'MouseUp1Control2',
    'display-menu',
    '-M',
    '-T',
    'Colour themes',
    '-x',
    'M',
    '-y',
    'M',
    '-t',
    '{mouse}',
    '-s',
    `bg=${current.surface},fg=${current.foreground}`,
    '-S',
    `fg=${current.border}`,
    '-H',
    `bg=${current.accent},fg=${current.surface},bold`,
  ];
  for (const theme of THEMES) {
    const mark = theme.name === current.name ? ' ✓' : '';
    const label = `#[fg=${theme.accent}]●#[default] ${theme.name}${mark}`;
    const shell = `node ${shellSingle(__filename)} --apply ${shellSingle(theme.name)} --session ${shellSingle(session)} --launcher ${shellSingle(launcher)}`;
    args.push(label, '', 'run-shell -b ' + tmuxArg(shell));
  }
  try {
    execFileSync('tmux', args, { stdio: 'ignore' });
  } catch {
    process.exit(1);
  }
}

function applyTheme(name) {
  const session = readArg('--session', process.env.QWEN_ENTRY_SESSION || 'qwen-entry');
  const launcher = readArg('--launcher', '');
  const theme = getTheme(name);
  const file = themeFilePath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, theme.name + '\n');
  } catch {
    process.exit(1);
  }
  if (!launcher) process.exit(1);
  try {
    execFileSync('bash', [launcher, '--apply-theme'], {
      env: { ...process.env, QWEN_ENTRY_SESSION: session },
      stdio: 'ignore',
    });
  } catch {
    process.exit(1);
  }
}

function printShellTheme() {
  const theme = loadTheme();
  const lines = [
    `THEME_NAME=${shellSingle(theme.name)}`,
    `THEME_SURFACE=${shellSingle(theme.surface)}`,
    `THEME_GRAY=${shellSingle(theme.gray)}`,
    `THEME_ACCENT=${shellSingle(theme.accent)}`,
    `THEME_BORDER=${shellSingle(theme.border)}`,
    `THEME_RED=${shellSingle(theme.red)}`,
    `THEME_FOREGROUND=${shellSingle(theme.foreground)}`,
    `THEME_SECONDARY=${shellSingle(theme.secondary)}`,
    `THEME_DIM=${shellSingle(theme.dim)}`,
    `THEME_GREEN=${shellSingle(theme.green)}`,
    `THEME_WARN=${shellSingle(theme.warn)}`,
    `THEME_GRADIENT_START=${shellSingle(theme.gradientStart)}`,
    `THEME_GRADIENT_END=${shellSingle(theme.gradientEnd)}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

module.exports = { THEMES, getTheme, loadTheme, themeFilePath };

if (require.main === module) {
  if (process.argv.includes('--install')) {
    installMenu();
  } else if (process.argv.includes('--apply')) {
    applyTheme(readArg('--apply', ''));
  } else if (process.argv.includes('--shell')) {
    printShellTheme();
  } else {
    process.exit(1);
  }
}
