#!/usr/bin/env node
'use strict';

/**
 * The model's seat, proven without a key.
 *
 * A stub OpenAI-compatible server stands in for the provider, so the model path
 * is exercised end to end: what is sent, what comes back, what the desk does
 * with it. Four things have to hold.
 *
 *   1. The model is primary: a clip the rules would take is refused when the
 *      model says it does not belong, and a clip the rules refuse for meaning is
 *      taken when the model says it belongs.
 *   2. The rules are the floor: a clip refused for having no creator is never
 *      sent to the model at all, and no answer can bring it back.
 *   3. A budget stops the spend: with no calls left the cycle still runs, on the
 *      rules, and says so.
 *   4. A dead provider changes nothing: the rules decision stands and the cycle
 *      completes.
 *
 *   node test/worker-model.mjs
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.WORKER_MODEL_TEST_PORT || 4316);
const STUB_PORT = Number(process.env.WORKER_STUB_PORT || 4317);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'model-test-token';

let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

async function check(name, fn) {
  try {
    const detail = await fn();
    passed += 1;
    log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, error: err.message });
    log(`  FAIL ${name} — ${err.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function req(method, url, { body, worker = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (worker) headers['x-worker-token'] = TOKEN;
  const response = await fetch(`${BASE}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = text;
  }
  return { status: response.status, data };
}

/** A stub chat completions endpoint that records every request it receives. */
function startStub() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => {
      raw += d;
    });
    req.on('end', () => {
      let payload = null;
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        payload = null;
      }
      seen.push(payload);
      const user = payload && payload.messages ? payload.messages.find((m) => m.role === 'user') : null;
      let clips = [];
      try {
        clips = JSON.parse(user.content).clips || [];
      } catch (err) {
        clips = [];
      }
      const results = clips.map((clip, i) => {
        const title = String(clip.title || '');
        // The desk's take: refuse the koshari clip the rules liked, and take the
        // NBA clip the rules refused, as an Arab clip.
        if (title.includes('الكشري')) return { i, region: 'egypt', take: false, worth: 2, reason: 'a food clip that looks like an advert for one shop' };
        if (title.includes('NBA')) return { i, region: 'arab', take: true, worth: 4, reason: 'the final is watched here too and the commentary is Arabic' };
        return { i, region: 'egypt', take: true, worth: 4, reason: 'local and watchable' };
      });
      const body = JSON.stringify({
        model: 'stub-model',
        choices: [{ message: { content: JSON.stringify({ results }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 500, completion_tokens: 120, total_tokens: 620 },
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
    });
  });
  return new Promise((resolve) => {
    server.listen(STUB_PORT, '127.0.0.1', () => resolve({ server, seen }));
  });
}

function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-model-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DB_PATH: path.join(dir, 'orbis.db'),
      UPLOAD_DIR: path.join(dir, 'uploads'),
      PORT: String(PORT),
      WORKER_ENABLED: '0',
      WORKER_ADMIN_TOKEN: TOKEN,
      WORKER_SOURCE: 'mock',
      WORKER_MEDIA_POLICY: 'auto',
      WORKER_MODEL_ON_MOCK: '1',
      JWT_ACCESS_SECRET: 'test-secret-that-is-long-enough-for-hs256-signing',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.output = [];
  child.stdout.on('data', (d) => child.output.push(String(d)));
  child.stderr.on('data', (d) => child.output.push(String(d)));
  child.dir = dir;
  return child;
}

async function waitForHealth(child, label) {
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) throw new Error(`${label} exited:\n${child.output.join('')}`);
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch (err) {
      /* not up */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} never became healthy`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 4000);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function main() {
  log('Trends desk — the model path, against a stub provider');
  const { server: stub, seen } = await startStub();

  let app = startServer({ AI_API_KEY: 'stub-key', AI_BASE_URL: `http://127.0.0.1:${STUB_PORT}/v1`, AI_MODEL: 'stub-model' });
  await waitForHealth(app, 'server with the model');

  let run;
  await check('the cycle sends a batch and the model decides', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    run = res.data.run;
    assert(run.model && run.model.used, `model not used: ${JSON.stringify(run.model)}`);
    assert(run.model.calls >= 1 && run.model.calls <= 2, `expected 1 or 2 calls, got ${run.model.calls}`);
    return `${run.model.reviewed} clips reviewed in ${run.model.calls} call(s)`;
  });

  await check('the model can refuse a clip the rules would take', async () => {
    const logRes = await req('GET', '/trends/log?kind=clip&limit=40', { worker: true });
    const refused = logRes.data.items.find((item) => item.subjectTitle.includes('الكشري'));
    assert(refused, 'no decision for the koshari clip');
    assert(refused.decision === 'refused' && refused.reasonCode === 'model_refused', `got ${refused.decision}/${refused.reasonCode}`);
    assert(refused.engine === 'model', `engine ${refused.engine}`);
    return refused.reasonText.slice(0, 110);
  });

  await check('the model can pass a clip the rules refused for meaning', async () => {
    const logRes = await req('GET', '/trends/log?kind=clip&limit=40', { worker: true });
    const taken = logRes.data.items.find((item) => item.subjectTitle.includes('NBA'));
    assert(taken, 'no decision for the NBA clip');
    // It passed the judgement; whether it got a slot this cycle is the cap's
    // business, not the model's.
    assert(['published', 'held'].includes(taken.decision), `got ${taken.decision}/${taken.reasonCode}: ${taken.reasonText}`);
    assert(taken.engine === 'model', `engine ${taken.engine}`);
    assert(taken.reasonText.includes('Took it on review'), taken.reasonText);
    return taken.reasonText.slice(0, 110);
  });

  await check('a hard refusal is never sent to the model', async () => {
    const sent = JSON.stringify(seen);
    assert(!sent.includes('أغرب حاجة شفتها في المنصورة'), 'the no-creator clip was sent to the model');
    assert(!sent.includes('لقطة'), 'the one-second clip was sent to the model');
    assert(!sent.includes('حادثة مروعة'), 'the unsafe clip was sent to the model');
    return 'no-creator, one-second and unsafe clips never cost a token';
  });

  await check('the spend is counted', async () => {
    const status = await req('GET', '/trends/status', { worker: true });
    assert(status.data.model.callsToday === run.model.calls, `callsToday ${status.data.model.callsToday} vs ${run.model.calls}`);
    assert(status.data.model.tokensToday.total === 620 * run.model.calls, `tokens ${JSON.stringify(status.data.model.tokensToday)}`);
    assert(status.data.model.estimatedCostTodayUsd > 0, 'no cost estimated');
    return `${status.data.model.callsToday} call, ${status.data.model.tokensToday.total} tokens, $${status.data.model.estimatedCostTodayUsd}`;
  });

  await stopServer(app);

  log('');
  log('A budget of zero calls');
  app = startServer({
    AI_API_KEY: 'stub-key',
    AI_BASE_URL: `http://127.0.0.1:${STUB_PORT}/v1`,
    AI_MODEL: 'stub-model',
    WORKER_MODEL_DAILY_CALL_BUDGET: '0',
  });
  await waitForHealth(app, 'server with no model budget');
  await check('the cycle still runs on the rules and says why', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    const run = res.data.run;
    assert(run.status === 'completed', `status ${run.status}`);
    assert(run.model && run.model.used === false && run.model.reason === 'daily_call_budget', JSON.stringify(run.model));
    assert(run.published >= 1, `published ${run.published}`);
    return `published ${run.published} on the rules, model skipped for budget`;
  });
  await stopServer(app);

  log('');
  log('A provider that is not there');
  app = startServer({
    AI_API_KEY: 'stub-key',
    AI_BASE_URL: 'http://127.0.0.1:4399/v1',
    AI_MODEL: 'stub-model',
  });
  await waitForHealth(app, 'server with a dead provider');
  await check('the rules stand and the cycle completes', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    const run = res.data.run;
    assert(run.status === 'completed', `status ${run.status}`);
    assert(run.model && run.model.error, `no error recorded: ${JSON.stringify(run.model)}`);
    assert(run.published >= 1, `published ${run.published}`);
    return `published ${run.published}, error recorded: ${String(run.model.error).slice(0, 60)}`;
  });
  await stopServer(app);
  stub.close();

  log('');
  log('The feedback loop');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-prior-'));
  const dbPath = path.join(dir, 'orbis.db');
  process.env.DB_PATH = dbPath;
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE, email TEXT, phone TEXT, password_hash TEXT,
      display_name TEXT, bio TEXT, avatar_url TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE posts (id TEXT PRIMARY KEY, user_id TEXT, content TEXT, media_url TEXT, media_type TEXT, kind TEXT,
      like_count INTEGER DEFAULT 0, comment_count INTEGER DEFAULT 0, view_count INTEGER DEFAULT 0, category TEXT DEFAULT 'general',
      created_at TEXT, updated_at TEXT, deleted_at TEXT);
  `);
  db.close();

  await check('a prior moves the score once a bucket has samples', async () => {
    const stats = await import('../src/worker/stats.js').then((m) => m.default || m);
    const map = new Map([
      ['category:food', { key: 'category:food', kind: 'category', n: 9, mean_rate: 0.06 }],
      ['category:news', { key: 'category:news', kind: 'category', n: 9, mean_rate: 0.001 }],
      ['category:sport', { key: 'category:sport', kind: 'category', n: 2, mean_rate: 0.2 }],
    ]);
    const good = stats.priorFor({ region: 'egypt', category: 'food', source: 'mock' }, map);
    const bad = stats.priorFor({ region: 'egypt', category: 'news', source: 'mock' }, map);
    const thin = stats.priorFor({ region: 'egypt', category: 'sport', source: 'mock' }, map);
    assert(good.bonus > 0, `good bonus ${good.bonus}`);
    assert(bad.bonus < 0, `bad bonus ${bad.bonus}`);
    assert(thin.bonus === 0, `thin bonus ${thin.bonus}`);
    return `food +${good.bonus}, news ${bad.bonus}, two samples ${thin.bonus}`;
  });

  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed) {
    for (const failure of failures) log(`  ${failure.name}: ${failure.error}`);
    process.exit(1);
  }
}

main().catch((err) => {
  log(`FATAL: ${err && err.stack}`);
  process.exit(1);
});
