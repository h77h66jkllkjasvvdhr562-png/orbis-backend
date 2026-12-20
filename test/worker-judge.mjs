#!/usr/bin/env node
'use strict';

/**
 * The judgement, without a server.
 *
 * These are the calls the desk makes all night, run directly against the two
 * modules that make them: regions.analyse() decides where a clip is from, and
 * judge.judgeClip() decides whether it belongs. No database, no HTTP, so a
 * failure here points at the decision and nothing else.
 *
 *   node test/worker-judge.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const regions = require('../src/worker/regions');
const judge = require('../src/worker/judge');
const reports = require('../src/worker/reports');
const workerConfig = require('../src/worker/config');

const NOW = Date.parse('2026-12-20T00:00:00Z');
let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function check(name, fn) {
  try {
    const detail = fn();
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

function item(overrides = {}) {
  return {
    source: 'mock',
    sourceId: `case-${Math.random().toString(36).slice(2)}`,
    title: 'الكشري بتاع وسط البلد',
    description: '',
    creatorName: 'أكل مصري',
    creatorUrl: 'https://www.youtube.com/@masryeats',
    originalUrl: 'https://www.youtube.com/watch?v=x',
    durationSec: 42,
    publishedAt: new Date(NOW - 5 * 3600 * 1000).toISOString(),
    stats: { views: 8200 },
    tags: [],
    ...overrides,
  };
}

function decide(overrides, ctx = {}) {
  return judge.judgeClip(item(overrides), { now: NOW, refusals: new Map(), published: new Map(), config: workerConfig, ...ctx });
}

log('Where a clip is from');
for (const [text, expected] of [
  ['الكشري بتاع وسط البلد', 'egypt'],
  ['أجمل أهداف مباراة الأهلي والزمالك', 'egypt'],
  ['مترو القاهرة الجديد أول يوم تشغيل', 'egypt'],
  ['أسعار الذهب النهاردة في مصر', 'egypt'],
  ['مهرجان جدة في الليل', 'arab'],
  ['أمطار دبي النهاردة', 'arab'],
  ['أشهر أكلة في الدار البيضاء', 'arab'],
  ['NBA Finals Game 7 full highlights', 'global'],
  ['Taylor Swift Eras Tour opening night', 'global'],
  ['iPhone 20 unboxing and camera test', 'global'],
]) {
  check(`"${text}" is ${expected}`, () => {
    const result = regions.analyse(text);
    assert(result.verdict === expected, `got ${result.verdict} (${JSON.stringify(result.hits)})`);
    return `${result.verdict}/${result.confidence} · ${[...result.hits.egypt, ...result.hits.arab, ...result.hits.foreign].slice(0, 3).join(', ') || 'language only'}`;
  });
}

check('a Jeddah festival is not called Egyptian by two contractions', () => {
  const result = regions.analyse('مهرجان جدة في الليل');
  assert(!result.hits.egypt.length, `Egyptian hits: ${result.hits.egypt.join(', ')}`);
  return 'no Egyptian hits';
});

log('');
log('What gets refused, and why');
const refusals = [
  ['no creator name', { creatorName: '', creatorUrl: '' }, 'no_creator'],
  ['no link to the original', { originalUrl: '' }, 'no_source_link'],
  ['a one-second clip', { durationSec: 1 }, 'too_short'],
  ['a forty-minute video', { durationSec: 2400 }, 'too_long'],
  ['a giveaway', { title: 'اشترك في القناة واربح 5000 جنيه من تليجرام' }, 'clickbait_spam'],
  ['graphic footage', { title: 'حادثة مروعة وجثة في الشارع' }, 'unsafe_content'],
  ['a live stream', { live: true }, 'not_a_clip'],
  ['an NBA clip', { title: 'NBA Finals Game 7 full highlights', creatorName: 'Hoops Daily' }, 'no_meaning_here'],
  ['a twelve-day-old clip', { publishedAt: new Date(NOW - 12 * 24 * 3600 * 1000).toISOString() }, 'stale_trend'],
  ['a clip nobody watched', { stats: { views: 40 }, publishedAt: new Date(NOW - 6 * 24 * 3600 * 1000).toISOString(), creatorUrl: '' }, 'not_worth_it'],
];
for (const [label, overrides, code] of refusals) {
  check(`refuses ${label}`, () => {
    const result = decide(overrides);
    assert(result.decision === 'refuse', `got ${result.decision}`);
    assert(result.reasonCode === code, `got ${result.reasonCode}: ${result.reasonText}`);
    return result.reasonText.slice(0, 110);
  });
}

check('every refusal names its reason in a sentence', () => {
  for (const [, overrides] of refusals) {
    const result = decide(overrides);
    assert(result.reasonText.length > 40 && /^Refused/.test(result.reasonText), `thin reason: ${result.reasonText}`);
  }
  return 'all refusal sentences are complete';
});

log('');
log('What gets taken');
check('takes an Egyptian clip with a named creator', () => {
  const result = decide({});
  assert(result.decision === 'accept', `${result.reasonCode}: ${result.reasonText}`);
  assert(result.score >= 60, `score ${result.score}`);
  return `${result.reasonCode} · score ${result.score}`;
});

check('takes an Arab clip that is not Egyptian', () => {
  const result = decide({ title: 'مهرجان جدة في الليل', creatorName: 'جدة اليوم' });
  assert(result.decision === 'accept', `${result.reasonCode}: ${result.reasonText}`);
  assert(result.reasonCode === 'local_arab', `got ${result.reasonCode}`);
  return `score ${result.score}`;
});

check('a global clip with ten times the views is still refused', () => {
  const result = decide({ title: 'NBA Finals Game 7 full highlights', stats: { views: 2400000 }, publishedAt: new Date(NOW - 3600 * 1000).toISOString() });
  assert(result.decision === 'refuse' && result.reasonCode === 'no_meaning_here', `got ${result.decision}/${result.reasonCode}`);
  return 'popularity did not buy it in';
});

log('');
log('Memory');
check('a clip refused before is refused again without being re-judged', () => {
  const target = item({ sourceId: 'memory-1' });
  const refusalsMap = new Map([['mock:memory-1', { reason_code: 'no_creator', refused_at: '2026-12-19T20:00:00Z', times_seen: 2 }]]);
  const result = judge.judgeClip(target, { now: NOW, refusals: refusalsMap, published: new Map(), config: workerConfig });
  assert(result.reasonCode === 'refused_before', `got ${result.reasonCode}`);
  assert(/Seen 2 time/.test(result.reasonText), result.reasonText);
  return result.reasonText.slice(0, 120);
});

check('a clip already published is refused as already published', () => {
  const target = item({ sourceId: 'published-1' });
  const publishedMap = new Map([['mock:published-1', { post_id: 'post-123', decided_at: '2026-12-19T22:00:00Z' }]]);
  const result = judge.judgeClip(target, { now: NOW, refusals: new Map(), published: publishedMap, config: workerConfig });
  assert(result.reasonCode === 'already_published', `got ${result.reasonCode}`);
  return result.reasonText.slice(0, 120);
});

log('');
log('Reading a complaint');
for (const [text, expected] of [
  ['التطبيق بيهنج كل مرة أفتح الريلز', 'defect'],
  ['الصور مش بتظهر لما أرفع صورة', 'defect'],
  ['النت عندي وحش والواي فاي بيقطع', 'not_ours'],
  ['هههههههه 😂 التطبيق بيقولي صاحبك مش صاحبك', 'joke'],
  ['ياريت تضيفوا خاصية تحميل الفيديوهات', 'feature_request'],
  ['التطبيق بيهنج لما أدوس على الإشعارات 😂', 'defect'],
  ['حاجة غريبة', 'unclear'],
]) {
  check(`"${text}" → ${expected}`, () => {
    const result = reports.classify(text);
    assert(result.verdict === expected, `got ${result.verdict}: ${result.reason}`);
    return `${result.verdict}/${result.severity}${result.component ? `/${result.component}` : ''}`;
  });
}

check('a joke that names a real failure is filed as a defect', () => {
  const result = reports.classify('التطبيق بيهنج لما أدوس على الإشعارات 😂');
  assert(result.verdict === 'defect', result.verdict);
  assert(/written as a joke/.test(result.reason), result.reason);
  return 'joke marker did not hide the bug';
});

log('');
log(`RESULT: ${passed} passed, ${failed} failed`);
if (failed) {
  log('');
  for (const failure of failures) log(`  ${failure.name}: ${failure.error}`);
  process.exit(1);
}
