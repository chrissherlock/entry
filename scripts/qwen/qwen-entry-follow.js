#!/usr/bin/env node
'use strict';

const fs = require('fs');

const EVENTS_PATH = process.argv[2] || process.env.HOME + '/.cache/qwen-entry/events.jsonl';
const POLL_MS = 100;
const MAX_READ = 256 * 1024;

let pos = 0;
let headLine = null;
let sessionId = null;

function readHead() {
  let fd;
  try {
    fd = fs.openSync(EVENTS_PATH, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const nl = buf.subarray(0, n).indexOf(10);
    if (nl < 0) return null;
    return buf.subarray(0, nl + 1).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function poll() {
  const head = readHead();
  if (head === null) return;
  if (head !== headLine) {
    headLine = head;
    pos = 0;
    sessionId = null;
  }

  let size;
  try {
    size = fs.statSync(EVENTS_PATH).size;
  } catch {
    return;
  }
  if (size < pos) {
    pos = 0;
    sessionId = null;
  }
  if (size <= pos) return;

  const length = Math.min(size - pos, MAX_READ);
  let buf;
  let fd;
  try {
    fd = fs.openSync(EVENTS_PATH, 'r');
    buf = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buf, 0, length, pos);
    buf = buf.subarray(0, read);
  } catch {
    return;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  let offset = 0;
  while (offset < buf.length) {
    const nl = buf.indexOf(10, offset);
    if (nl < 0) break;
    const line = buf.subarray(offset, nl).toString('utf8').trim();
    const lineBytes = nl - offset + 1;
    if (line === '') {
      pos += lineBytes;
      offset = nl + 1;
      continue;
    }
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      break;
    }
    if (!ev || typeof ev !== 'object') break;
    const sid = typeof ev.session_id === 'string' ? ev.session_id : null;
    if (sessionId === null) sessionId = sid;
    else if (sid !== null && sid !== sessionId) break;
    process.stdout.write(line + '\n');
    pos += lineBytes;
    offset = nl + 1;
  }
}

setInterval(poll, POLL_MS);
poll();
