#!/usr/bin/env node
'use strict';

/**
 * End-to-end proof for the trends desk.
 *
 * Starts the real server on a throwaway database, runs real cycles against the
 * mock source, and checks what a person would check: something went in, it
 * landed in the database, the API served it, the attribution is on it, the
 * refusals are remembered, the switch takes the source off without taking the
 * app down, and a restart does not forget any of it.
 *
 *   node test/worker.mjs
 *
 * Exits 0 only if every check passed. Every request prints the status and the
 * body it actually received, so a failure can be read rather than guessed.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.WORKER_TEST_PORT || 4312);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'worker-test-token';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-worker-'));
const DB_PATH = path.join(DIR, 'orbis.db');
const UPLOAD_DIR = path.join(DIR, 'uploads');

let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function trim(value, max = 300) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

async function check(name, fn) {
  try {
    const detail = await fn();
    passed += 1;
    log(`  ok   ${name}${detail ? ` — ${trim(detail, 200)}` : ''}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, error: err.message });
    log(`  FAIL ${name} — ${err.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function req(method, url, { body, token, worker = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (worker) headers['x-worker-token'] = TOKEN;
  const response = await fetch(`${BASE}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = text;
  }
  return { status: response.status, data };
}

function startServer(extraEnv = {}, reuseDir = null) {
  const dir = reuseDir || DIR;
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
      JWT_ACCESS_SECRET: 'test-secret-that-is-long-enough-for-hs256-signing',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = [];
  child.stdout.on('data', (d) => output.push(String(d)));
  child.stderr.on('data', (d) => output.push(String(d)));
  child.output = output;
  return child;
}

async function waitForHealth(child, label) {
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`${label} exited before becoming healthy:\n${child.output.join('')}`);
    }
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch (err) {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} never became healthy:\n${child.output.join('')}`);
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
  log(`Orbis trends desk — end-to-end proof`);
  log(`database: ${DB_PATH}`);
  log('');

  let server = startServer();
  await waitForHealth(server, 'server');

  // A viewer, so /reels can be read the way the app reads it.
  const reg = await req('POST', '/auth/register', {
    body: { email: `viewer.${Date.now()}@orbis.test`, password: 'WorkerTest123!', displayName: 'Viewer' },
  });
  const viewerToken = reg.data && reg.data.accessToken;
  log(`registered viewer: HTTP ${reg.status}`);
  assert(viewerToken, 'no access token from /auth/register');

  // A normal reel, so the switch can be shown not to touch anything else.
  const ownReel = await req('POST', '/posts', {
    token: viewerToken,
    body: { content: 'ريل عادي من مستخدم', mediaUrl: '/uploads/demo-reel.mp4', mediaType: 'video', kind: 'reel' },
  });
  log(`created a human reel: HTTP ${ownReel.status}`);
  assert(ownReel.status === 201, `expected 201 from POST /posts, got ${ownReel.status}`);

  log('');
  log('1. A cycle runs and decides');
  let run1;
  await check('cycle 1 fetches the catalogue and publishes', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    run1 = res.data && res.data.run;
    assert(res.status === 200, `HTTP ${res.status}`);
    assert(run1.fetched === 17, `expected 17 items, got ${run1.fetched}`);
    assert(run1.published === 2, `expected 2 published (the per-cycle cap), got ${run1.published}`);
    return `${run1.fetched} fetched, ${run1.accepted} accepted, ${run1.published} published, ${run1.refused} refused, ${run1.held} held`;
  });

  await check('the refusals cover the cases that matter', async () => {
    const codes = new Set((run1.decisions || []).filter((d) => d.decision === 'refused').map((d) => d.reasonCode));
    for (const code of ['no_meaning_here', 'no_creator', 'too_short', 'clickbait_spam', 'not_a_clip', 'stale_trend', 'not_worth_it']) {
      assert(codes.has(code), `missing refusal ${code}; got ${[...codes].join(', ')}`);
    }
    return [...codes].join(', ');
  });

  await check('every decision carries a reason sentence and the interest mode it used', async () => {
    const res = await req('GET', '/trends/log?kind=clip&limit=50', { worker: true });
    assert(res.status === 200, `HTTP ${res.status}`);
    const bad = res.data.items.filter((item) => !item.reasonText || item.reasonText.length < 30);
    assert(bad.length === 0, `${bad.length} decisions without a usable reason`);
    const noMode = res.data.items.filter((item) => !item.evidence || !item.evidence.interests || !item.evidence.interests.mode);
    assert(noMode.length === 0, `${noMode.length} decisions do not say which interest mode judged them`);
    const modes = [...new Set(res.data.items.map((item) => item.evidence.interests.mode))];
    return `${res.data.items.length} decisions, interest mode: ${modes.join(', ')}`;
  });

  log('');
  log('2. What went in comes out of the API');
  let trendPostId = null;
  await check('/reels serves the published clip with its creator and link', async () => {
    const res = await req('GET', '/reels?limit=20', { token: viewerToken });
    assert(res.status === 200, `HTTP ${res.status}`);
    const trend = res.data.items.find((item) => item.source && item.source.platform === 'mock');
    assert(trend, 'no trend clip in /reels');
    trendPostId = trend.id;
    assert(/صاحب الفيديو:/.test(trend.content), 'caption has no creator line');
    // The caption carries a label, not an address: a percent-encoded URL is
    // unreadable on a card. The address is in the source block.
    assert(/شوف الأصل على/.test(trend.content), 'caption has no link label');
    assert(!/https?:\/\//.test(trend.content), 'caption still prints a raw URL');
    assert(trend.source.creatorName && trend.source.originalUrl, 'source block is incomplete');
    assert(/^https?:/.test(trend.source.originalUrl), 'source block has no openable URL');
    assert(trend.source.label && trend.source.host, 'source block has no display label or host');
    assert(trend.author && trend.author.username === 'orbis.trends', `author is ${trend.author && trend.author.username}`);
    return `${trend.author.username} | ${trend.source.creatorName} | ${trend.source.originalUrl}`;
  });

  await check('the hosted media is served by the app itself', async () => {
    const res = await req('GET', '/reels?limit=20', { token: viewerToken });
    const trend = res.data.items.find((item) => item.source && item.source.platform === 'mock');
    assert(trend.mediaUrl && trend.mediaUrl.startsWith('/uploads/'), `mediaUrl is ${trend.mediaUrl}`);
    const media = await fetch(`${BASE}${trend.mediaUrl}`);
    assert(media.status === 200, `media HTTP ${media.status}`);
    assert(media.headers.get('content-type') === 'video/mp4', `content-type ${media.headers.get('content-type')}`);
    const bytes = Buffer.from(await media.arrayBuffer());
    assert(bytes.length > 1000, `media is ${bytes.length} bytes`);
    return `${trend.mediaUrl} · ${bytes.length} bytes · ${media.headers.get('content-type')}`;
  });

  log('');
  log('3. Memory: the same clip does not come back');
  await check('a second cycle refuses what it already published', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    const codes = (res.data.run.decisions || []).map((d) => d.reasonCode);
    assert(codes.includes('already_published'), `no already_published in ${codes.join(', ')}`);
    return `${res.data.run.published} published, codes: ${[...new Set(codes)].join(', ')}`;
  });

  await check('cycle 2 refuses the repeat of a refusal as refused_before', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 2 } });
    const run = res.data.run;
    const codes = (run.decisions || []).map((d) => d.reasonCode);
    assert(codes.includes('refused_before'), `no refused_before in ${codes.join(', ')}`);
    assert(codes.includes('already_published'), `no already_published in ${codes.join(', ')}`);
    assert(run.published >= 1, `expected the new metro clip to publish, published ${run.published}`);
    const memory = await req('GET', '/trends/refusals', { worker: true });
    assert(memory.data.count >= 8, `refusal memory has ${memory.data.count} rows`);
    return `${memory.data.count} refusals remembered`;
  });

  await check('cycle 3 is quiet and says so instead of inventing content', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 3 } });
    const run = res.data.run;
    assert(run.fetched === 0, `fetched ${run.fetched}`);
    assert(run.published === 0, `published ${run.published}`);
    const logRes = await req('GET', '/trends/log?kind=run&limit=5', { worker: true });
    const quiet = logRes.data.items.find((item) => item.reasonCode === 'nothing_new');
    assert(quiet, 'no nothing_new entry in the run log');
    return quiet.reasonText.slice(0, 120);
  });

  log('');
  log('4. The switch');
  await check('switching the source off hides its clips and leaves the app up', async () => {
    const before = await req('GET', '/reels?limit=30', { token: viewerToken });
    const trendBefore = before.data.items.filter((item) => item.source).length;
    const kill = await req('POST', '/trends/kill', { worker: true, body: { enabled: false } });
    assert(kill.status === 200, `HTTP ${kill.status}`);
    assert(kill.data.hidden >= 3, `hid ${kill.data.hidden} clips`);

    const after = await req('GET', '/reels?limit=30', { token: viewerToken });
    const trendAfter = after.data.items.filter((item) => item.source).length;
    const humanAfter = after.data.items.filter((item) => !item.source).length;
    assert(trendAfter === 0, `${trendAfter} trend clips still served`);
    assert(humanAfter >= 1, 'the human reel disappeared too');

    const health = await req('GET', '/health');
    assert(health.status === 200 && health.data.database === 'ok', 'health is not ok with the source off');
    return `${trendBefore} trend clips before, ${trendAfter} after, ${humanAfter} human reels still served, health ok`;
  });

  await check('a cycle while switched off is skipped, not attempted', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    assert(res.data.run.skipped === 'source_switched_off', `skipped=${res.data.run.skipped}`);
    return res.data.run.skipped;
  });

  await check('switching it back on restores the clips', async () => {
    const kill = await req('POST', '/trends/kill', { worker: true, body: { enabled: true } });
    assert(kill.data.enabled === true, 'not re-enabled');
    const after = await req('GET', '/reels?limit=30', { token: viewerToken });
    const trendAfter = after.data.items.filter((item) => item.source).length;
    assert(trendAfter >= 3, `only ${trendAfter} trend clips came back`);
    return `${trendAfter} clips visible again`;
  });

  log('');
  log('5. Reading a complaint');
  const reports = [
    { text: 'التطبيق بيهنج كل مرة أفتح الريلز', expect: 'defect' },
    { text: 'النت عندي وحش والواي فاي بيقطع', expect: 'not_ours' },
    { text: 'هههههههه 😂 التطبيق بيقولي صاحبك مش صاحبك', expect: 'joke' },
    { text: 'ياريت تضيفوا خاصية تحميل الفيديوهات', expect: 'feature_request' },
    { text: 'التطبيق بيهنج لما أدوس على الإشعارات 😂', expect: 'defect' },
  ];
  for (const item of reports) {
    await check(`"${item.text}" → ${item.expect}`, async () => {
      const res = await req('POST', '/trends/reports', { worker: true, body: { text: item.text } });
      assert(res.status === 200, `HTTP ${res.status}`);
      assert(res.data.verdict === item.expect, `got ${res.data.verdict}: ${res.data.reason}`);
      return `${res.data.verdict}/${res.data.severity}${res.data.component ? `/${res.data.component}` : ''}`;
    });
  }

  log('');
  log('6. A restart does not forget');
  const beforeRestart = await req('GET', '/trends/log?limit=1', { worker: true });
  await stopServer(server);
  server = startServer();
  await waitForHealth(server, 'restarted server');
  await check('the decision log survives the restart', async () => {
    const after = await req('GET', '/trends/log?limit=1', { worker: true });
    assert(after.status === 200, `HTTP ${after.status}`);
    assert(after.data.items[0].id === beforeRestart.data.items[0].id, 'the newest decision changed across the restart');
    const count = await req('GET', '/trends/log?limit=500', { worker: true });
    return `${count.data.count} decisions still on record`;
  });
  await check('the refusal memory survives the restart', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 2 } });
    const codes = (res.data.run.decisions || []).map((d) => d.reasonCode);
    assert(codes.includes('refused_before') || codes.includes('already_published'), `codes: ${codes.join(', ')}`);
    return [...new Set(codes)].join(', ');
  });

  log('');
  log('7. The rolling window retires, it does not delete');
  await stopServer(server);
  server = startServer({ WORKER_RETENTION_HOURS: '0' });
  await waitForHealth(server, 'server with a zero window');
  await check('a cycle with a zero-hour window retires every clip', async () => {
    const before = new Database(DB_PATH, { readonly: true })
      .prepare("SELECT post_id FROM worker_clips WHERE decision = 'published'")
      .all()
      .map((row) => row.post_id);
    const res = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    assert(res.data.run.retired.length >= 3, `retired ${res.data.run.retired.length}`);
    assert(res.data.run.retired.every((id) => before.includes(id)), 'retired a clip that did not exist before the cycle');
    const db = new Database(DB_PATH, { readonly: true });
    const rows = db
      .prepare("SELECT source_id, retired_at, media_purged_at, post_id, creator_name, original_url, storage_key FROM worker_clips WHERE decision = 'published'")
      .all();
    db.close();
    // The invariant: a retired clip is never served. A clip published in this
    // same cycle is still live, which is correct — it is younger than the window.
    const retiredPostIds = new Set(rows.filter((row) => row.retired_at).map((row) => row.post_id));
    const feed = await req('GET', '/reels?limit=30', { token: viewerToken });
    const stillServed = feed.data.items.filter((item) => retiredPostIds.has(item.id));
    assert(stillServed.length === 0, `${stillServed.length} retired clips are still served`);
    assert(rows.length >= 3, `only ${rows.length} published rows`);
    const preRows = rows.filter((row) => before.includes(row.post_id));
    assert(preRows.every((row) => row.retired_at), 'a row that predates the window was not marked retired');
    assert(rows.every((row) => row.creator_name && row.original_url && row.post_id), 'a retired row lost its attribution or its post');
    const purged = preRows.filter((row) => row.media_purged_at && row.storage_key);
    assert(purged.length >= 3, `only ${purged.length} rows had their bytes purged`);
    for (const row of purged) {
      const file = path.join(UPLOAD_DIR, row.storage_key);
      assert(!fs.existsSync(file), `the bytes for ${row.source_id} are still on disk`);
    }
    return `${preRows.length} rows retired, attribution kept, ${purged.length} media files removed`;
  });

  log('');
  log('8. The window on a real clock, across cycles');
  await stopServer(server);
  const clockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-clock-'));
  server = startServer({ WORKER_RETENTION_HOURS: '0.001' }, clockDir); // 3.6 seconds
  await waitForHealth(server, 'server with a 3.6 second window');
  // A fresh database means a fresh viewer: the token from the earlier one is gone.
  const clockReg = await req('POST', '/auth/register', {
    body: { email: `clock.${Date.now()}@orbis.test`, password: 'ClockTest123!', displayName: 'قارئ' },
  });
  const clockToken = clockReg.data && clockReg.data.accessToken;
  assert(clockToken, 'no viewer token on the clock database');
  await check('a clip retires when the clock passes it, not when a test says so', async () => {
    const first = await req('POST', '/trends/run', { worker: true, body: { cycle: 1 } });
    assert(first.data.run.published >= 1, `published ${first.data.run.published}`);
    const liveNow = await req('GET', '/reels?limit=30', { token: clockToken });
    const servedNow = liveNow.data.items.filter((item) => item.source).length;
    assert(servedNow >= 1, 'nothing was served right after publishing');

    await new Promise((resolve) => setTimeout(resolve, 5000));

    const second = await req('POST', '/trends/run', { worker: true, body: { cycle: 2 } });
    assert(second.data.run.retired.length >= 1, `retired ${second.data.run.retired.length} after the clock passed`);
    const later = await req('GET', '/reels?limit=30', { token: clockToken });
    const db = new Database(path.join(clockDir, 'orbis.db'), { readonly: true });
    const rows = db.prepare("SELECT post_id, retired_at, creator_name, original_url FROM worker_clips WHERE decision = 'published'").all();
    db.close();
    const retiredIds = new Set(rows.filter((row) => row.retired_at).map((row) => row.post_id));
    const leaked = later.data.items.filter((item) => retiredIds.has(item.id));
    assert(leaked.length === 0, `${leaked.length} retired clips still served`);
    assert(rows.every((row) => !row.retired_at || (row.creator_name && row.original_url)), 'a retired clip lost its credit');
    return `${second.data.run.retired.length} retired by the clock after 5s, ${retiredIds.size} gone from the feed, credit kept`;
  });
  await stopServer(server);

  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed) {
    log('');
    for (const failure of failures) log(`  ${failure.name}: ${failure.error}`);
    process.exit(1);
  }
  log(`database kept at ${DB_PATH}`);
}

main().catch(async (err) => {
  log(`FATAL: ${err && err.stack}`);
  process.exit(1);
});
