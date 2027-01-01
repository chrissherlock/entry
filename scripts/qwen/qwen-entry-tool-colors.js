#!/usr/bin/env node
'use strict';

const path = require('path');
const { loadTheme } = require(path.join(__dirname, 'qwen-entry-themes.js'));

const DEFAULT_CODES = {
  accent: '139;124;246',
  green: '95;168;112',
  red: '207;102;112',
  dim: '113;113;122',
};

function toCode(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
}

let cachedName = '';
let codes = null;

function currentCodes() {
  const theme = loadTheme();
  if (!codes || theme.name !== cachedName) {
    cachedName = theme.name;
    codes = {
      accent: toCode(theme.accent),
      green: toCode(theme.green),
      red: toCode(theme.red),
      dim: toCode(theme.dim),
    };
  }
  return codes;
}

function colorize(text) {
  const c = currentCodes();
  return text
    .replace(new RegExp(`38;2;${DEFAULT_CODES.accent}`, 'g'), `38;2;${c.accent}`)
    .replace(new RegExp(`38;2;${DEFAULT_CODES.green}`, 'g'), `38;2;${c.green}`)
    .replace(new RegExp(`38;2;${DEFAULT_CODES.red}`, 'g'), `38;2;${c.red}`)
    .replace(new RegExp(`38;2;${DEFAULT_CODES.dim}`, 'g'), `38;2;${c.dim}`);
}

let remainder = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  const combined = remainder + chunk;
  const split = combined.lastIndexOf('\n');
  if (split < 0) {
    remainder = combined;
    return;
  }
  remainder = combined.slice(split + 1);
  process.stdout.write(colorize(combined.slice(0, split + 1)));
});
process.stdin.on('end', () => {
  if (remainder) process.stdout.write(colorize(remainder));
});
process.stdin.resume();
