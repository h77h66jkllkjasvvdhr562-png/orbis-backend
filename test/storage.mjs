#!/usr/bin/env node
'use strict';

/**
 * The storage seam, both ways round.
 *
 * The upload path worked while the serving path did not, and that asymmetry is
 * what breaks on a real host: files land somewhere, and nothing hands them back.
 * This test proves GET /uploads/<key> answers from the same seam the upload went
 * through, for the local volume and for an object store, with the URL shape the
 * client already parses.
 *
 * The bucket half runs against a stand-in HTTP origin in this process, not
 * against R2: the signing and streaming code is exercised, the network is not.
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail).slice(0, 400)}`}`);
  }
}

const ROOT = process.cwd();
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-storage-'));
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(2048), Buffer.from([0xff, 0xd9])]);

function startApp(env, port) {
  const child = spawn('node', ['src/server.js'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), JWT_ACCESS_SECRET: 'storage-secret-0123456789abcdef', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  return { child, log: () => log };
}

async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function register(base) {
  const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const res = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `storage_${stamp}@orbis.test`, username: `storage_${stamp}`, password: 'Storage1234!' }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`register failed: ${res.status} ${JSON.stringify(data)}`);
  return data.accessToken;
}

async function upload(base, token, bytes) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'photo.jpg');
  const res = await fetch(`${base}/media`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, data: await res.json() };
}

/* ------------------------------------------------------------ local volume */
async function localVolume() {
  console.log('\nlocal volume driver');
  const uploadDir = path.join(WORK, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const port = 4310;
  const app = startApp({ DB_PATH: path.join(WORK, 'local.db'), UPLOAD_DIR: uploadDir, STORAGE_DRIVER: 'local' }, port);
  const base = `http://127.0.0.1:${port}`;
  try {
    if (!(await waitFor(`${base}/health`))) {
      check('local app starts', false, app.log().slice(-400));
      return;
    }
    const token = await register(base);
    check('a user can register and get a token', !!token);

    const put = await upload(base, token, JPEG);
    check('upload returns 201 with /uploads/<file>', put.status === 201 && /^\/uploads\/[\w.-]+$/.test(put.data.media.url), put.data);
    const key = put.data.media.filename;

    const served = await fetch(`${base}${put.data.media.url}`);
    const servedBytes = Buffer.from(await served.arrayBuffer());
    check('GET /uploads/<file> returns 200', served.status === 200, served.status);
    check('served bytes are byte-identical to the upload', servedBytes.equals(JPEG), { got: servedBytes.length, want: JPEG.length });
    check('served content-type is the uploaded type', served.headers.get('content-type') === 'image/jpeg', served.headers.get('content-type'));
    check('served response is cacheable', /max-age=604800/.test(served.headers.get('cache-control') || ''), served.headers.get('cache-control'));
    check('served response advertises ranges', served.headers.get('accept-ranges') === 'bytes', served.headers.get('accept-ranges'));

    const ranged = await fetch(`${base}${put.data.media.url}`, { headers: { Range: 'bytes=0-99' } });
    const rangedBytes = Buffer.from(await ranged.arrayBuffer());
    check('Range request returns 206', ranged.status === 206, ranged.status);
    check('Range request returns exactly the asked slice', rangedBytes.length === 100 && rangedBytes.equals(JPEG.subarray(0, 100)), rangedBytes.length);
    check('Range response carries Content-Range', /^bytes 0-99\/\d+$/.test(ranged.headers.get('content-range') || ''), ranged.headers.get('content-range'));

    const missing = await fetch(`${base}/uploads/does-not-exist.jpg`);
    check('a missing file returns 404 JSON', missing.status === 404, missing.status);

    const traversal = await fetch(`${base}/uploads/${encodeURIComponent('../../etc/passwd')}`);
    check('a path traversal attempt does not escape the upload directory', traversal.status === 404, traversal.status);

    const del = await fetch(`${base}/media/${put.data.media.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    check('DELETE /media/:id returns 204', del.status === 204, del.status);
    check('the file is gone from the volume after delete', !fs.existsSync(path.join(uploadDir, key)));
    check('the same URL now 404s', (await fetch(`${base}${put.data.media.url}`)).status === 404);
  } finally {
    app.child.kill();
  }
}

/* ------------------------------------------------------------ object store */
function fakeBucket() {
  const objects = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const key = decodeURIComponent(new URL(req.url, 'http://x').pathname.split('/').slice(2).join('/'));
      requests.push({ method: req.method, key, authorization: req.headers.authorization || '', range: req.headers.range || null });
      if (req.method === 'PUT') {
        objects.set(key, { body, type: req.headers['content-type'] || 'application/octet-stream' });
        res.writeHead(200).end();
        return;
      }
      if (req.method === 'DELETE') {
        const existed = objects.delete(key);
        res.writeHead(existed ? 204 : 404).end();
        return;
      }
      const found = objects.get(key);
      if (!found) {
        res.writeHead(404).end('missing');
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-length': String(found.body.length), 'content-type': found.type }).end();
        return;
      }
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(Number(m[2]), found.body.length - 1) : found.body.length - 1;
        const slice = found.body.subarray(start, end + 1);
        res.writeHead(206, {
          'content-type': found.type,
          'content-length': String(slice.length),
          'content-range': `bytes ${start}-${end}/${found.body.length}`,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { 'content-type': found.type, 'content-length': String(found.body.length) }).end(found.body);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, objects, requests, port: server.address().port }));
  });
}

async function objectStore() {
  console.log('\nobject store driver (stand-in origin, not R2)');
  const bucket = await fakeBucket();
  const port = 4311;
  const uploadDir = path.join(WORK, 'unused-volume');
  const app = startApp(
    {
      DB_PATH: path.join(WORK, 'bucket.db'),
      UPLOAD_DIR: uploadDir,
      STORAGE_DRIVER: 'bucket',
      MEDIA_BUCKET: 'orbis-media',
      MEDIA_BUCKET_ENDPOINT: `http://127.0.0.1:${bucket.port}`,
      MEDIA_BUCKET_REGION: 'auto',
      MEDIA_BUCKET_KEY: 'testkey',
      MEDIA_BUCKET_SECRET: 'testsecret',
    },
    port
  );
  const base = `http://127.0.0.1:${port}`;
  try {
    if (!(await waitFor(`${base}/health`))) {
      check('bucket-mode app starts', false, app.log().slice(-500));
      return;
    }
    const token = await register(base);
    const put = await upload(base, token, JPEG);
    check('upload with the bucket driver returns 201', put.status === 201, put.data);
    check('the URL is still /uploads/<file>, not a bucket URL', /^\/uploads\/[\w.-]+$/.test(put.data.media.url || ''), put.data.media && put.data.media.url);
    check('nothing was written to the volume', !fs.existsSync(uploadDir) || fs.readdirSync(uploadDir).length === 0);

    const key = put.data.media.filename;
    check('the object exists in the bucket', bucket.objects.has(key), [...bucket.objects.keys()]);
    check('the upload was signed (SigV4 authorization header)', /^AWS4-HMAC-SHA256 Credential=testkey\//.test(bucket.requests.find((r) => r.method === 'PUT')?.authorization || ''), bucket.requests[0]);

    const served = await fetch(`${base}${put.data.media.url}`);
    const servedBytes = Buffer.from(await served.arrayBuffer());
    check('GET /uploads/<file> streams the object back', served.status === 200, served.status);
    check('streamed bytes are byte-identical', servedBytes.equals(JPEG), { got: servedBytes.length, want: JPEG.length });
    check('streamed content-type comes from the bucket', served.headers.get('content-type') === 'image/jpeg', served.headers.get('content-type'));

    const ranged = await fetch(`${base}${put.data.media.url}`, { headers: { Range: 'bytes=100-199' } });
    const rangedBytes = Buffer.from(await ranged.arrayBuffer());
    check('Range through the proxy returns 206', ranged.status === 206, ranged.status);
    check('Range through the proxy returns the right slice', rangedBytes.equals(JPEG.subarray(100, 200)), rangedBytes.length);

    const del = await fetch(`${base}/media/${put.data.media.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    check('DELETE /media/:id returns 204 in bucket mode', del.status === 204, del.status);
    check('the object is gone from the bucket', !bucket.objects.has(key));
    check('the URL now 404s', (await fetch(`${base}${put.data.media.url}`)).status === 404);
  } finally {
    app.child.kill();
    bucket.server.close();
  }
}

/* ------------------------------------------------------------ misconfiguration */
async function refusesHalfConfiguredBucket() {
  console.log('\nrefusing a half-configured bucket');
  const port = 4312;
  const app = startApp(
    { DB_PATH: path.join(WORK, 'half.db'), UPLOAD_DIR: path.join(WORK, 'half'), STORAGE_DRIVER: 'bucket', MEDIA_BUCKET: 'orbis-media' },
    port
  );
  const started = await waitFor(`http://127.0.0.1:${port}/health`, 8);
  await new Promise((r) => setTimeout(r, 400));
  const log = app.log();
  app.child.kill();
  check('the server does not come up with a half-configured bucket', !started, log.slice(-300));
  check('the error names the missing variables', /MEDIA_BUCKET_ENDPOINT/.test(log) && /MEDIA_BUCKET_SECRET/.test(log), log.slice(-400));
  const halfDir = path.join(WORK, 'half');
  check(
    'it does not silently fall back to the volume',
    !fs.existsSync(halfDir) || fs.readdirSync(halfDir).length === 0,
    fs.existsSync(halfDir) ? fs.readdirSync(halfDir) : 'no directory'
  );
}

await localVolume();
await objectStore();
await refusesHalfConfiguredBucket();

console.log(`\nstorage RESULT: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(`failed: ${failures.join(' | ')}`);
  process.exit(1);
}
