import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createVisionCacheKey,
  extractTextFromReceiptBuffer,
  isReusableVisionBinary,
  resolveVisionBinaryPath,
  resolveVisionCacheDir,
} from '../../../src/models/ocr/ocr.js';

test('OCR helper cache uses platform cache locations outside the application data tree', () => {
  assert.equal(
    resolveVisionCacheDir({ platform: 'darwin', home: '/Users/example', env: {} }),
    '/Users/example/Library/Caches/Entry/ocr'
  );
  assert.equal(
    resolveVisionCacheDir({ platform: 'linux', home: '/home/example', env: { XDG_CACHE_HOME: '/var/cache/example' } }),
    '/var/cache/example/entry/ocr'
  );
  assert.equal(
    resolveVisionCacheDir({ platform: 'linux', home: '/home/example', env: { XDG_CACHE_HOME: 'relative-cache' } }),
    '/home/example/.cache/entry/ocr'
  );
  assert.equal(
    resolveVisionCacheDir({ platform: 'win32', home: 'C:\\Users\\example', env: { LOCALAPPDATA: 'C:\\Users\\example\\AppData\\Local' } }),
    'C:\\Users\\example\\AppData\\Local\\Entry\\Cache\\ocr'
  );
});

test('OCR helper uses the writable cache directory allocated by systemd', () => {
  assert.equal(
    resolveVisionCacheDir({
      platform: 'linux',
      home: '/nonexistent',
      env: { CACHE_DIRECTORY: '/var/cache/entry' },
    }),
    '/var/cache/entry/ocr'
  );
});

test('OCR helper cache identity is stable but changes with source, platform, or architecture', () => {
  const base = { source: 'print("version one")', platform: 'darwin', arch: 'arm64' };
  const key = createVisionCacheKey(base);
  assert.equal(createVisionCacheKey(base), key);
  assert.notEqual(createVisionCacheKey({ ...base, source: 'print("version two")' }), key);
  assert.notEqual(createVisionCacheKey({ ...base, platform: 'linux' }), key);
  assert.notEqual(createVisionCacheKey({ ...base, arch: 'x64' }), key);
  assert.equal(
    resolveVisionBinaryPath({ cacheDir: '/cache/entry/ocr', ...base }),
    `/cache/entry/ocr/vision-${key}`
  );
  assert.notEqual(
    resolveVisionBinaryPath({ cacheDir: '/cache/entry/ocr', ...base, source: 'new source' }),
    `/cache/entry/ocr/vision-${key}`
  );
});

test('OCR cache reuses only a non-empty regular binary at the version-specific path', (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ocr-cache-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const binaryPath = path.join(cacheDir, 'vision-current-version');
  assert.equal(isReusableVisionBinary(binaryPath), false);
  fs.writeFileSync(binaryPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  assert.equal(isReusableVisionBinary(binaryPath), true);
  fs.writeFileSync(binaryPath, Buffer.alloc(0));
  assert.equal(isReusableVisionBinary(binaryPath), false);
  fs.rmSync(binaryPath);
  fs.mkdirSync(binaryPath);
  assert.equal(isReusableVisionBinary(binaryPath), false);
});

test('OCR temporary directory is removed when the initial receipt write fails', async () => {
  const originalWriteFileSync = fs.writeFileSync;
  let createdTempDir = null;
  fs.writeFileSync = function patchedWriteFileSync(filePath, ...args) {
    const resolvedPath = path.resolve(String(filePath));
    if (resolvedPath.startsWith(path.join(os.tmpdir(), 'entry-ocr-') + path.sep)) {
      createdTempDir = path.dirname(resolvedPath);
      throw new Error('injected initial receipt write failure');
    }
    return originalWriteFileSync.call(this, filePath, ...args);
  };

  try {
    await assert.rejects(
      extractTextFromReceiptBuffer({
        buffer: Buffer.from('receipt bytes'),
        mimeType: 'image/png',
        engine: 'tesseract',
      }),
      /injected initial receipt write failure/
    );
  } finally {
    fs.writeFileSync = originalWriteFileSync;
  }

  assert.ok(createdTempDir, 'the test intercepted the initial receipt write');
  assert.equal(fs.existsSync(createdTempDir), false, 'the request temporary directory was removed');
});
