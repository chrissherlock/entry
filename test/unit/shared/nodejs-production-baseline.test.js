import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

test('#808 AC-02.1: .nvmrc, package.json, and CI workflow align on ESM, Node.js version, and lint gate', () => {
  const nvmrc = fs.readFileSync(path.join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
  assert.match(nvmrc, /^v\d+\.\d+\.\d+$/, '.nvmrc must pin an explicit Node.js semver');

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module', 'package.json must declare ESM ("type": "module")');
  assert.ok(pkg.engines?.node, 'package.json must declare engines.node');
  assert.match(pkg.dependencies?.express || '', /^\^?5\./, 'Entry must use Express 5');
  assert.ok(pkg.scripts?.lint, 'package.json must declare a reproducible npm run lint script');

  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ciYml, /\.nvmrc/, 'CI workflow must select the pinned Node.js version from .nvmrc');
  assert.match(ciYml, /npm run lint\b/, 'CI workflow must run npm run lint');
});

test('#808 AC-02.1: Express 5 forwards rejected async route promises to central error middleware with client-safe 500 body', async () => {
  const app = express();
  app.get('/boom', async () => {
    throw new Error('SENSITIVE_DB_INTERNAL_DETAIL');
  });
  app.use((err, _req, res, _next) => {
    res.status(500).json({
      error: 'Internal server error',
      code: 'INTERNAL_ERROR',
    });
  });

  // Invoke the Express 5 app handler directly with synthetic req/res objects (no socket binding required)
  const response = await new Promise((resolve, reject) => {
    const req = {
      method: 'GET',
      url: '/boom',
      headers: { host: 'localhost' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    const headers = {};
    let statusCode = 200;
    let payload = '';
    const res = {
      statusCode: 200,
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      getHeader(k) {
        return headers[k.toLowerCase()];
      },
      removeHeader(k) {
        delete headers[k.toLowerCase()];
      },
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      json(body) {
        payload = JSON.stringify(body);
        resolve({ statusCode, body });
        return this;
      },
      end(chunk) {
        if (chunk) payload += String(chunk);
        resolve({ statusCode, body: payload });
      },
    };
    app.handle(req, res, (err) => {
      if (err) reject(err);
    });
  });

  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.body, { error: 'Internal server error', code: 'INTERNAL_ERROR' });
  assert.doesNotMatch(JSON.stringify(response.body), /SENSITIVE_DB_INTERNAL_DETAIL/);
});
