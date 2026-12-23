import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveCatalogStoragePath } from '../../../src/security/catalog-paths.js';

test('resolveCatalogStoragePath accepts safe paths and rejects lexical and Windows-specific escapes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  try {
    fs.mkdirSync(path.join(root, 'systems'));
    assert.equal(
      resolveCatalogStoragePath(root, 'systems/books.db'),
      path.join(root, 'systems', 'books.db')
    );

    const reservedDeviceNames = [
      'CON', 'PRN', 'AUX', 'NUL', 'CLOCK
    for (const candidate of invalidPaths) {
      assert.throws(() => resolveCatalogStoragePath(root, candidate), Error, candidate);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects existing symlink ancestors and leaves targets untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');

    assert.throws(() => resolveCatalogStoragePath(root, 'linked/sentinel'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects a symlink at the final path component', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(path.join(outside, 'sentinel'), path.join(root, 'books.db'));

    assert.throws(() => resolveCatalogStoragePath(root, 'books.db'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
, 'CONIN
    for (const candidate of invalidPaths) {
      assert.throws(() => resolveCatalogStoragePath(root, candidate), Error, candidate);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects existing symlink ancestors and leaves targets untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');

    assert.throws(() => resolveCatalogStoragePath(root, 'linked/sentinel'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects a symlink at the final path component', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(path.join(outside, 'sentinel'), path.join(root, 'books.db'));

    assert.throws(() => resolveCatalogStoragePath(root, 'books.db'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
, 'CONOUT
    for (const candidate of invalidPaths) {
      assert.throws(() => resolveCatalogStoragePath(root, candidate), Error, candidate);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects existing symlink ancestors and leaves targets untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');

    assert.throws(() => resolveCatalogStoragePath(root, 'linked/sentinel'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects a symlink at the final path component', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(path.join(outside, 'sentinel'), path.join(root, 'books.db'));

    assert.throws(() => resolveCatalogStoragePath(root, 'books.db'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
,
      ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
      ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
      ...['¹', '²', '³'].flatMap((suffix) => [`COM${suffix}`, `LPT${suffix}`]),
    ];
    const invalidPaths = [
      '../outside',
      'systems/../../outside',
      '/etc/passwd',
      'C:/Windows/win.ini',
      '\\\\server\\share\\file',
      'systems\\\\escape',
      'systems//empty',
      'systems/./dot',
      'systems/name:stream',
      ...reservedDeviceNames.flatMap((name) => [
        `systems/${name}`,
        `systems/${name}.txt`,
        `systems/${name.toLowerCase()}.db`,
      ]),
      'systems/CON .txt',
      'systems/file.',
      'systems/file ',
    ];
    for (const candidate of invalidPaths) {
      assert.throws(() => resolveCatalogStoragePath(root, candidate), Error, candidate);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects existing symlink ancestors and leaves targets untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');

    assert.throws(() => resolveCatalogStoragePath(root, 'linked/sentinel'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('resolveCatalogStoragePath rejects a symlink at the final path component', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'sentinel'), 'untouched');
    fs.symlinkSync(path.join(outside, 'sentinel'), path.join(root, 'books.db'));

    assert.throws(() => resolveCatalogStoragePath(root, 'books.db'), /symbolic link/i);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
