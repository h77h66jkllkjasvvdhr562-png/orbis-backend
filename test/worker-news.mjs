#!/usr/bin/env node
'use strict';

/**
 * The news job, proven against the real feed formats.
 *
 * Three fixtures captured from live feeds (BBC Arabic, Youm7's Arabic dates, DW's
 * RSS 1.0/RDF) are served by a local stub, so the test never depends on a news
 * site being up and never touches the network. What it checks:
 *
 *   1. All three formats parse, including the Arabic date.
 *   2. An item is published as a post, with the outlet name and the link in it,
 *      and the source block on the API says the same.
 *   3. A story with no outlet is refused, the same way a clip with no creator is.
 *   4. The same story is refused as refused_before on the next cycle.
 *   5. The news window retires old stories without deleting the row.
 *
 *   node test/worker-news.mjs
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
const PORT = Number(process.env.WORKER_NEWS_TEST_PORT || 4318);
const STUB_PORT = Number(process.env.WORKER_NEWS_STUB_PORT || 4319);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'news-test-token';
const FIXTURES = path.join(__dirname, 'fixtures', 'rss');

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

async function req(method, url, { body, token, worker = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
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

/** Serve the three fixtures, plus a broken feed and one with no outlet name. */
function startStub() {
  const server = http.createServer((req, res) => {
    const map = {
      '/bbc.xml': 'bbc-arabic.xml',
      '/youm7.xml': 'youm7.xml',
      '/dw.xml': 'dw-arabic.xml',
      '/broken.xml': null,
    };
    const file = map[req.url];
    if (file === null) {
      res.writeHead(500);
      res.end('nope');
      return;
    }
    if (!file) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    // The fixtures carry fixed dates, so a fresh run tomorrow would skip every
    // item as old and the test would fail for the calendar rather than the code.
    // The stub serves them as if they were just published, a few minutes apart.
    let xml = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
    let offset = 0;
    xml = xml.replace(/<pubDate>[^<]*<\/pubDate>/g, () => {
      offset += 7;
      return `<pubDate>${new Date(Date.now() - offset * 60 * 1000).toUTCString()}</pubDate>`;
    });
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(xml);
  });
  return new Promise((resolve) => server.listen(STUB_PORT, '127.0.0.1', () => resolve(server)));
}

function startServer(extraEnv = {}, reuseDir = null) {
  const dir = reuseDir || fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-news-'));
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
      WORKER_NEWS_ENABLED: '1',
      WORKER_NEWS_FEEDS: [
        `BBC عربي|http://127.0.0.1:${STUB_PORT}/bbc.xml|arab|10`,
        `اليوم السابع|http://127.0.0.1:${STUB_PORT}/youm7.xml|egypt|8`,
        `DW عربية|http://127.0.0.1:${STUB_PORT}/dw.xml|arab|8`,
        `مكسور|http://127.0.0.1:${STUB_PORT}/broken.xml|arab|5`,
      ].join(','),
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
  log('Trends desk — the news job');
  const stub = await startStub();

  const app = startServer();
  await waitForHealth(app, 'server');

  const reg = await req('POST', '/auth/register', {
    body: { email: `news.${Date.now()}@orbis.test`, password: 'NewsTest123!', displayName: 'قارئ' },
  });
  const token = reg.data && reg.data.accessToken;
  assert(token, 'no viewer token');

  let firstRun;
  await check('all three feed formats parse, and a broken feed is reported', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { job: 'news' } });
    firstRun = res.data.run;
    assert(res.status === 200, `HTTP ${res.status}`);
    assert(firstRun.fetched > 15, `only ${firstRun.fetched} items parsed`);
    assert(firstRun.feeds.some((f) => f.skippedOld > 0), 'old items were not reported as skipped');
    const ok = firstRun.feeds.filter((f) => f.ok).map((f) => f.outlet);
    const broken = firstRun.feeds.find((f) => !f.ok);
    assert(ok.length === 3, `feeds ok: ${ok.join(', ')}`);
    assert(broken, 'the broken feed was not reported');
    return `${firstRun.fetched} items from ${ok.join(', ')}; ${broken.outlet} reported ${broken.status || broken.error}`;
  });

  await check('a story lands as a post with its outlet and its link', async () => {
    assert(firstRun.published >= 1, `published ${firstRun.published}`);
    const feed = await req('GET', '/feed?scope=global&limit=20', { token });
    assert(feed.status === 200, `feed HTTP ${feed.status}`);
    const item = feed.data.items.find((post) => post.source && post.source.platform === 'rss');
    assert(item, 'no news post in the feed');
    assert(/المصدر:/.test(item.content), 'caption lacks the outlet');
    // The link lives in the source block, so the caption carries no read-on
    // fragment and no markup: the card is text a person can read.
    assert(!/اقرأ/.test(item.content), 'caption still carries a read-on fragment');
    assert(!/&lt;|&gt;|href=/.test(item.content), 'caption carries escaped markup');
    assert(!/https?:\/\//.test(item.content), 'caption prints a raw URL');
    assert(/^https?:/.test(item.source.originalUrl), 'source block has no openable URL');
    assert(item.source.label && item.source.host, 'source block has no label or host');
    assert(item.source.creatorName, 'source block has no outlet');
    // The card is published by the outlet, not by the pipeline: a feed of sixty
    // channels must not read as one account.
    assert(item.author.username !== 'orbis.trends', 'post is still authored by the desk account');
    assert(item.author.displayName, 'author has no display name');
    assert(item.mediaType === 'video' || item.mediaType === 'image', `mediaType ${item.mediaType}`);
    return `${item.source.creatorName} | ${item.source.originalUrl.slice(0, 60)}`;
  });

  await check('a channel upload under the floor is ranked low, not refused', async () => {
    const news = await import('../src/worker/news.js').then((m) => m.default || m);
    const item = {
      source: 'youtube',
      sourceId: 'test-channel-upload',
      title: 'ملخص مباراة الأهلي والزمالك',
      outlet: 'قناة نادي',
      originalUrl: 'https://www.youtube.com/watch?v=test',
      publishedAt: new Date(Date.now() - 400 * 3600 * 1000).toISOString(),
      category: 'news',
      sourceWeight: 1,
    };
    const ctx = { now: Date.now(), refusals: new Map(), published: new Map(), video: true, fromChannel: true, config: { minScore: 95 } };
    const fromChannel = news.judgeNews(item, ctx);
    assert(fromChannel.decision === 'accept', `channel upload was ${fromChannel.decision}/${fromChannel.reasonCode}`);
    assert(fromChannel.reasonCode === 'channel_upload_ranked_low', `code ${fromChannel.reasonCode}`);
    assert(/ranked low rather than dropped/.test(fromChannel.reasonText), 'reason does not say it was ranked low');

    // Fresh, so the only thing that can refuse it is the floor itself.
    const fromFeed = news.judgeNews(
      { ...item, source: 'rss', outlet: 'موقع', publishedAt: new Date(Date.now() - 3600 * 1000).toISOString() },
      { ...ctx, fromChannel: false }
    );
    assert(fromFeed.decision === 'refuse' && fromFeed.reasonCode === 'not_worth_it', `general feed was ${fromFeed.decision}/${fromFeed.reasonCode}`);
    return 'channel upload accepted and ranked low; the same item from a general feed refused';
  });

  await check('a story with no outlet is refused, like a clip with no creator', async () => {
    const rss = await import('../src/worker/sources/rss.js').then((m) => m.default || m);
    const news = await import('../src/worker/news.js').then((m) => m.default || m);
    const items = rss.parseFeed(fs.readFileSync(path.join(FIXTURES, 'bbc-arabic.xml'), 'utf8'), { outlet: '', region: 'arab', weight: 10 });
    assert(items.length > 0, 'fixture parsed to nothing');
    const decision = news.judgeNews({ ...items[0], outlet: '' }, { now: Date.now(), refusals: new Map(), published: new Map() });
    assert(decision.decision === 'refuse' && decision.reasonCode === 'no_outlet', `${decision.decision}/${decision.reasonCode}`);
    return decision.reasonText.slice(0, 100);
  });

  await check('an Arabic headline is not refused as "not in Arabic" because its description is Latin', async () => {
    const news = await import('../src/worker/news.js').then((m) => m.default || m);
    const cases = [
      'خالد بيومي يوجه رسالة شديدة اللهجة لوزير الشباب والرياضة بسبب الاسماعيلي',
      'الإسماعيلي يقترب من إنهاء أزمة إيقاف القيد.. ماذا تبقى؟',
    ];
    for (const title of cases) {
      // The description a Google News item carries is a link and a Latin outlet
      // name; measuring the script mix on that is what threw these away.
      const decision = news.judgeNews(
        {
          source: 'google_news',
          sourceId: `regression-${title.length}`,
          outlet: 'اليوم السابع',
          title,
          description: '<a href="https://news.google.com/rss/articles/CBMi">einabaa elwatany newspaper</a>',
          originalUrl: 'https://news.google.com/rss/articles/CBMi',
          publishedAt: new Date(Date.now() - 1800000).toISOString(),
          sourceWeight: 7,
        },
        { now: Date.now(), refusals: new Map(), published: new Map() }
      );
      assert(decision.reasonCode !== 'not_in_arabic', `refused as not_in_arabic: ${title.slice(0, 40)}`);
      assert(decision.evidence.region.verdict !== 'global', `verdict ${decision.evidence.region.verdict} for ${title.slice(0, 40)}`);
    }
    return `${cases.length} Arabic headlines kept`;
  });

  await check('the same story is refused from memory on the next cycle', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { job: 'news' } });
    const codes = (res.data.run.decisions || []).map((d) => d.reasonCode);
    assert(codes.includes('refused_before'), `codes: ${[...new Set(codes)].join(', ')}`);
    return `${codes.filter((c) => c === 'refused_before').length} remembered refusals`;
  });

  await check('an old story retires without losing its outlet or link', async () => {
    const db = new Database(path.join(app.dir, 'orbis.db'), { readonly: true });
    const before = db.prepare("SELECT post_id FROM worker_clips WHERE source = 'rss' AND decision = 'published'").all();
    db.close();
    await stopServer(app);

    const app2 = startServer({ WORKER_NEWS_RETENTION_HOURS: '0' }, app.dir);
    await waitForHealth(app2, 'server with a zero news window');
    const res = await req('POST', '/trends/run', { worker: true, body: { job: 'news' } });
    assert(res.data.run.retired.length >= 1, `retired ${res.data.run.retired.length}`);

    const db2 = new Database(path.join(app2.dir, 'orbis.db'), { readonly: true });
    const rows = db2
      .prepare("SELECT post_id, retired_at, creator_name, original_url FROM worker_clips WHERE source = 'rss' AND decision = 'published'")
      .all();
    db2.close();
    const pre = rows.filter((row) => before.some((b) => b.post_id === row.post_id));
    assert(pre.every((row) => row.retired_at), 'a story was not retired');
    assert(pre.every((row) => row.creator_name && row.original_url), 'a retired story lost its outlet or link');
    await stopServer(app2);
    return `${pre.length} stories retired, outlet and link kept`;
  });

  stub.close();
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
