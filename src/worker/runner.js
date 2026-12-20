'use strict';

/**
 * The loop, and the reasons it is allowed to do nothing.
 *
 * One cycle is: ask the source for a country chart, judge every item, publish
 * the ones that pass, retire the ones that fell out of the window, and write the
 * run down. A cycle that publishes nothing is a normal cycle, not a failure: an
 * empty chart, a full hour's quota, a feed already 40% trends, the source
 * switched off. Each of those has its own line in the log, so "why is there
 * nothing new" has an answer that is not "it must have broken".
 */

const crypto = require('crypto');
const db = require('../db');
const workerConfig = require('./config');
const sources = require('./sources');
const judge = require('./judge');
const visual = require('./visual');
const stats = require('./stats');
const news = require('./news');
const interests = require('./interests');
const clubstore = require('./clubstore');
const quota = require('./quota');
const kindsources = require('./kindsources');
const rss = require('./sources/rss');
const log = require('./log');
const state = require('./state');
const publish = require('./publish');

let timer = null;
let newsTimer = null;
let running = false;
let newsRunning = false;

function refusalMap() {
  const map = new Map();
  for (const row of db.prepare('SELECT * FROM worker_refusals').all()) {
    map.set(`${row.source}:${row.source_id}`, row);
  }
  return map;
}

function publishedMap() {
  const map = new Map();
  const rows = db
    .prepare("SELECT source, source_id, post_id, decided_at, retired_at FROM worker_clips WHERE decision = 'published'")
    .all();
  for (const row of rows) map.set(`${row.source}:${row.source_id}`, row);
  return map;
}

function publishedInLastHour(now) {
  const since = new Date(now - 3600 * 1000).toISOString();
  return db
    .prepare("SELECT COUNT(*) AS n FROM worker_clips WHERE decision = 'published' AND decided_at >= ?")
    .get(since).n;
}

function feedShare(now) {
  const since = new Date(now - 24 * 3600 * 1000).toISOString();
  const total = db
    .prepare("SELECT COUNT(*) AS n FROM posts WHERE kind = 'reel' AND deleted_at IS NULL AND created_at >= ?")
    .get(since).n;
  const trends = db
    .prepare(
      `SELECT COUNT(*) AS n FROM worker_clips c
       JOIN posts p ON p.id = c.post_id
       WHERE c.decision = 'published' AND c.retired_at IS NULL
         AND p.deleted_at IS NULL AND p.created_at >= ?`
    )
    .get(since).n;
  return { total, trends, share: total === 0 ? 0 : trends / total };
}

function isEnabled() {
  // The switch is separate from WORKER_ENABLED: WORKER_ENABLED decides whether
  // the scheduler starts with the server, the switch decides whether the source
  // is allowed to run at all. A manual cycle on a server with the scheduler off
  // is a normal thing to do; a manual cycle while the source is switched off is
  // not, and it says so.
  const flag = state.get('source_enabled', true);
  return flag === true || flag === 1 || flag === 'true';
}

function setEnabled(enabled) {
  state.set('source_enabled', Boolean(enabled));
  return Boolean(enabled);
}

/**
 * The news job. One cycle: ask every feed, judge, publish within the caps,
 * retire what is older than the news window, write it down.
 *
 * It shares the refusal memory, the decision log, the rolling window and the
 * switch with the video job, because a story and a clip are the same kind of
 * promise to a reader: who made it, where it came from, and why it is here.
 */
/**
 * One club-fill cycle: the clubs whose own sources are the stalest, a few at a
 * time, so every club is pulled on its own schedule and no single cycle spends
 * the YouTube quota.
 */
async function runClubsOnce({ trigger = 'schedule', now = Date.now(), limit = null } = {}) {
  const cfg = workerConfig.quota;
  const clubs = clubstore.dueClubs({ now, limit: limit || cfg.clubsPerCycle });
  const summary = {
    job: 'clubs',
    trigger,
    startedAt: new Date(now).toISOString(),
    clubs: [],
    published: 0,
    refused: 0,
    unitsSpent: 0,
    quota: quota.report(now),
  };
  for (const club of clubs) {
    try {
      const filled = await clubstore.fillFromSources(club, { now });
      summary.clubs.push({ slug: club.slug, name: club.name, published: filled.published, refused: filled.refused, news: filled.news.fetched, channel: filled.channel.fetched, skipped: filled.skipped || filled.channel.skipped || null });
      summary.published += filled.published;
      summary.refused += filled.refused;
      summary.unitsSpent += filled.unitsSpent || 0;
    } catch (err) {
      summary.clubs.push({ slug: club.slug, name: club.name, error: String(err && err.message).slice(0, 200) });
    }
  }
  summary.quota = quota.report(now);
  summary.clubsReconciled = clubstore.reconcile({ now });
  return summary;
}

/**
 * One kind-source cycle: news, comedy, art and celebrity each poll their own
 * channels. These items belong to the kind, not to a subject.
 */
async function runKindsOnce({ trigger = 'schedule', now = Date.now(), kinds = null } = {}) {
  kindsources.ensureSources();
  const list = kinds || ['news', 'comedy', 'art', 'celebrity', 'social', 'culture'];
  const summary = { job: 'kinds', trigger, startedAt: new Date(now).toISOString(), kinds: [], published: 0, refused: 0 };
  for (const kind of list) {
    try {
      // social and culture come from public feeds rather than channels: the
      // tag timeline and the two RSS outlets. Kinds with channels use fillKind.
      const filled = kindsources.hasFeeds(kind)
        ? await kindsources.fillFeeds(kind, { now })
        : await kindsources.fillKind(kind, { now });
      summary.kinds.push({
        kind,
        accepted: filled.accepted,
        rejected: filled.rejected,
        published: filled.published,
        refused: filled.refused,
        ...(filled.feeds ? { feeds: filled.feeds } : {}),
      });
      summary.published += filled.published;
      summary.refused += filled.refused;
    } catch (err) {
      summary.kinds.push({ kind, error: String(err && err.message).slice(0, 160) });
    }
  }
  // Live channels are published once and refreshed, not re-served each cycle.
  // Off by default until the desk is told to carry them.
  if (String(process.env.WORKER_LIVE_ENABLED || '0') === '1') {
    try {
      summary.live = require('./live').publishLive({ now });
    } catch (err) {
      summary.live = { error: String(err && err.message).slice(0, 160) };
    }
  }
  // Mining runs after the kinds: names out of what was just ingested, then a
  // bounded number of them resolved to channels. One name per cycle is about
  // thirty an hour, which is a scan, not a burst.
  try {
    const mine = require('./mine');
    const harvested = mine.harvest({});
    const resolved = await mine.resolveCandidates({ budget: Number(process.env.WORKER_MINE_BUDGET || 1) });
    summary.mining = {
      harvested: harvested.kept,
      attempted: resolved.attempted,
      accepted: resolved.accepted,
      rejected: resolved.rejected,
      uploadsPerHourAdded: resolved.uploadsPerHour,
    };
  } catch (err) {
    summary.mining = { error: String(err && err.message).slice(0, 160) };
  }
  return summary;
}

async function runNewsOnce({ trigger = 'schedule', now = Date.now() } = {}) {
  if (newsRunning) return { skipped: 'already_running', at: new Date(now).toISOString() };
  newsRunning = true;

  const runId = crypto.randomUUID();
  const startedAt = new Date(now).toISOString();
  const summary = {
    runId,
    job: 'news',
    trigger,
    startedAt,
    source: 'rss',
    fetched: 0,
    accepted: 0,
    refused: 0,
    published: 0,
    held: 0,
    retired: [],
    feeds: [],
    status: 'completed',
    skipped: null,
    error: null,
    decisions: [],
  };

  try {
    if (!isEnabled()) {
      summary.skipped = 'source_switched_off';
      summary.status = 'skipped';
      log.record({ kind: 'run', subjectId: runId, decision: 'skipped', reasonCode: 'source_switched_off', reasonText: 'News cycle skipped: the source switch is off.', engine: 'rules', evidence: { job: 'news' } });
      return summary;
    }
    if (!workerConfig.news.enabled) {
      summary.skipped = 'news_disabled';
      summary.status = 'skipped';
      return summary;
    }

    summary.retired = await publish.retireExpired({
      retentionHours: workerConfig.news.retentionHours,
      now,
      sources: ['rss'],
    });

    const fetched = await rss.fetchNews({ now });
    summary.feeds = fetched.feeds;
    summary.fetched = fetched.items.length;

    const ctx = {
      now,
      refusals: refusalMap(),
      published: publishedMap(),
      priors: stats.allPriors(),
      interests: interests.profile(),
      config: workerConfig,
    };

    const hourCount = publishedInLastHour(now);
    let publishedThisCycle = 0;

    for (const item of fetched.items) {
      const decision = news.judgeNews(item, ctx);

      if (decision.decision === 'refuse') {
        summary.refused += 1;
        if (publish.REMEMBERED_REFUSALS.includes(decision.reasonCode)) publish.rememberRefusal(item, decision);
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'refused',
          reasonCode: decision.reasonCode,
          reasonText: decision.reasonText,
          score: decision.score,
          engine: decision.engine,
          evidence: { ...decision.evidence, job: 'news' },
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'refused', reasonCode: decision.reasonCode, reasonText: decision.reasonText });
        continue;
      }

      summary.accepted += 1;
      const overCycle = publishedThisCycle >= workerConfig.news.maxPublishPerCycle;
      const overHour = hourCount + publishedThisCycle >= workerConfig.news.maxPublishPerHour;
      if (overCycle || overHour) {
        summary.held += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'held',
          reasonCode: overCycle ? 'news_cycle_cap' : 'news_hour_cap',
          reasonText: `Held: it passed (score ${decision.score}, "${decision.reasonText}") but the news desk is at its ${overCycle ? 'per-cycle' : 'hourly'} cap. It stays a candidate for the next minute.`,
          score: decision.score,
          engine: decision.engine,
          evidence: { ...decision.evidence, job: 'news' },
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'held', reasonCode: entry.reason_code, reasonText: entry.reason_text });
        continue;
      }

      try {
        const { createPost } = require('../services/createPost');
        const result = news.publishNews(item, decision, createPost);
        publishedThisCycle += 1;
        summary.published += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'published',
          reasonCode: decision.reasonCode,
          reasonText: decision.reasonText,
          score: decision.score,
          engine: decision.engine,
          evidence: { ...decision.evidence, job: 'news', postId: result.postId },
          postId: result.postId,
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'published', reasonCode: decision.reasonCode, reasonText: decision.reasonText, postId: result.postId });
      } catch (err) {
        summary.refused += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'failed',
          reasonCode: 'publish_failed',
          reasonText: `Failed: the story passed (score ${decision.score}) but publishing failed: ${String(err && err.message).slice(0, 200)}.`,
          score: decision.score,
          engine: decision.engine,
          evidence: { job: 'news', error: String(err && err.message).slice(0, 300) },
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'failed', reasonCode: 'publish_failed', reasonText: entry.reason_text });
      }
    }

    summary.clubs = clubstore.reconcile({ now });

    log.record({
      kind: 'run',
      subjectId: runId,
      decision: summary.published > 0 ? 'published' : fetched.items.length === 0 ? 'quiet' : 'completed',
      reasonCode: fetched.items.length === 0 ? 'nothing_new' : 'news_cycle_done',
      reasonText:
        fetched.items.length === 0
          ? `News cycle finished quiet: ${summary.feeds.filter((f) => f.ok).length} feeds answered, none with a new item.`
          : `News cycle: ${summary.fetched} stories from ${summary.feeds.filter((f) => f.ok).length} feeds, ${summary.accepted} passed, ${summary.published} published, ${summary.refused} refused, ${summary.held} held, ${summary.retired.length} retired.`,
      engine: 'rules',
      evidence: { job: 'news', feeds: summary.feeds, published: summary.published, refused: summary.refused },
    });

    recordNewsRun(summary, 'completed');
    return summary;
  } catch (err) {
    summary.status = 'failed';
    summary.error = String((err && err.code ? `${err.code}: ` : '') + (err && err.message)).slice(0, 500);
    log.record({ kind: 'run', subjectId: runId, decision: 'failed', reasonCode: (err && err.code) || 'news_run_failed', reasonText: `News cycle failed: ${summary.error}.`, engine: 'rules', evidence: { job: 'news' } });
    recordNewsRun(summary, 'failed');
    return summary;
  } finally {
    newsRunning = false;
  }
}

function recordNewsRun(summary, status) {
  db.prepare(
    `INSERT INTO worker_runs (id, started_at, finished_at, source, regions, fetched, accepted, refused, published, units_spent, status, error)
     VALUES (@id, @started_at, @finished_at, 'rss', @feeds, @fetched, @accepted, @refused, @published, 0, @status, @error)`
  ).run({
    id: summary.runId,
    started_at: summary.startedAt,
    finished_at: new Date().toISOString(),
    feeds: (summary.feeds || []).filter((f) => f.ok).map((f) => f.outlet).join(','),
    fetched: summary.fetched,
    accepted: summary.accepted,
    refused: summary.refused,
    published: summary.published,
    status,
    error: summary.error ? String(summary.error).slice(0, 500) : '',
  });
}

function staticRefusal(rules, check) {
  return {
    ...rules,
    decision: 'refuse',
    reasonCode: 'static_frame',
    reasonText: `Refused: the file is a still. Over ${check.frames} frames a second apart there was ${check.motion} of movement and ${check.detail} of detail, which is a card with a title on it, not a clip.`,
    score: 0,
    breakdown: {},
    evidence: { ...rules.evidence, visual: check },
  };
}

/**
 * The model's pass. It runs on what survived the floor, in batches, inside a
 * daily call budget, and it is the primary judge of region and meaning. When it
 * is not configured, out of budget or failing, the rules decision stands and the
 * run says which of those it was.
 */
async function reviewWithModel(screened, ctx) {
  const cfg = workerConfig.model;
  if (!cfg.enabled) return { used: false, reason: 'model_disabled', reviewed: 0 };
  if (workerConfig.source === 'mock' && process.env.WORKER_MODEL_ON_MOCK !== '1') {
    // The mock catalogue exists to test the rules; spending tokens on made-up
    // clips is a way to pay for nothing. Tests set WORKER_MODEL_ON_MOCK=1.
    return { used: false, reason: 'mock_source', reviewed: 0 };
  }
  const provider = require('../services/aiProvider');
  if (!provider.isConfigured()) return { used: false, reason: 'model_not_configured', reviewed: 0 };

  const candidates = screened.filter((entry) => !judge.isHardRefusal(entry.decision));
  if (!candidates.length) return { used: false, reason: 'nothing_passed_the_floor', reviewed: 0 };

  const callsToday = Number(state.get(`model_calls:${state.today()}`, 0)) || 0;
  const budgetLeft = cfg.dailyCallBudget - callsToday;
  if (budgetLeft <= 0) return { used: false, reason: 'daily_call_budget', reviewed: 0 };

  const perBatch = Math.max(1, cfg.batchSize);
  const affordable = Math.min(candidates.length, budgetLeft * perBatch);
  const entries = candidates.slice(0, affordable).map((entry) => ({ item: entry.item, rules: entry.decision }));

  const result = await judge.reviewBatch(entries, { provider });
  state.set(`model_calls:${state.today()}`, callsToday + result.calls);
  if (result.usage && result.usage.total_tokens) {
    const key = `model_tokens:${state.today()}`;
    const spent = state.get(key, { in: 0, out: 0, total: 0 }) || { in: 0, out: 0, total: 0 };
    state.set(key, {
      in: spent.in + (result.usage.prompt_tokens || 0),
      out: spent.out + (result.usage.completion_tokens || 0),
      total: spent.total + (result.usage.total_tokens || 0),
    });
  }

  let applied = 0;
  for (const entry of entries) {
    const verdict = result.verdicts.get(`${entry.item.source}:${entry.item.sourceId}`);
    if (!verdict) continue;
    const target = screened.find((row) => row.item === entry.item);
    if (!target) continue;
    target.decision = judge.applyModelVerdict(entry.item, target.decision, verdict, ctx);
    applied += 1;
  }

  return {
    used: result.calls > 0,
    calls: result.calls,
    reviewed: applied,
    skippedByBudget: candidates.length - affordable,
    error: result.error,
  };
}

/**
 * @returns {Promise<object>} a summary a route can return and a person can read
 */
async function runOnce({ trigger = 'schedule', cycle = null, now = Date.now() } = {}) {
  if (running) return { skipped: 'already_running', at: new Date(now).toISOString() };
  running = true;

  const runId = crypto.randomUUID();
  const startedAt = new Date(now).toISOString();
  const summary = {
    runId,
    trigger,
    startedAt,
    source: workerConfig.source,
    cycle: null,
    regions: [],
    fetched: 0,
    accepted: 0,
    refused: 0,
    published: 0,
    held: 0,
    retired: [],
    unitsSpent: 0,
    status: 'completed',
    skipped: null,
    error: null,
    decisions: [],
    model: null,
  };

  const recordRun = (status) => {
    db.prepare(
      `INSERT INTO worker_runs (id, started_at, finished_at, source, regions, fetched, accepted, refused, published, units_spent, status, error)
       VALUES (@id, @started_at, @finished_at, @source, @regions, @fetched, @accepted, @refused, @published, @units_spent, @status, @error)`
    ).run({
      id: runId,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      source: workerConfig.source,
      regions: summary.regions.join(','),
      fetched: summary.fetched,
      accepted: summary.accepted,
      refused: summary.refused,
      published: summary.published,
      units_spent: summary.unitsSpent,
      status,
      error: summary.error ? String(summary.error).slice(0, 500) : '',
    });
  };

  try {
    if (!isEnabled()) {
      summary.skipped = 'source_switched_off';
      summary.status = 'skipped';
      log.record({
        kind: 'run',
        subjectId: runId,
        decision: 'skipped',
        reasonCode: 'source_switched_off',
        reasonText: 'Cycle skipped: the source switch is off, so the desk did not ask any platform for anything.',
        engine: 'rules',
        evidence: { trigger },
      });
      recordRun('skipped');
      return summary;
    }

    const adapter = sources.get(workerConfig.source);
    if (typeof adapter.isConfigured === 'function' && !adapter.isConfigured()) {
      summary.skipped = 'source_not_configured';
      summary.status = 'skipped';
      summary.error = adapter.blocked
        ? `blocked: ${adapter.blocked.reason}`
        : `${workerConfig.source} needs ${(adapter.requires.env || []).join(', ') || 'configuration'} before it can fetch anything.`;
      log.record({
        kind: 'run',
        subjectId: runId,
        decision: 'skipped',
        reasonCode: adapter.blocked ? 'adapter_blocked' : 'source_not_configured',
        reasonText: `Cycle skipped: ${summary.error}`,
        engine: 'rules',
        evidence: { source: adapter.name },
      });
      recordRun('skipped');
      return summary;
    }

    const spent = state.unitsToday();
    if (spent >= workerConfig.dailyUnitBudget) {
      summary.skipped = 'daily_budget_reached';
      summary.status = 'skipped';
      log.record({
        kind: 'run',
        subjectId: runId,
        decision: 'skipped',
        reasonCode: 'daily_budget_reached',
        reasonText: `Cycle skipped: ${spent} of ${workerConfig.dailyUnitBudget} quota units are already spent today. The desk does not spend past its budget to keep a cadence.`,
        engine: 'rules',
        evidence: { spent, budget: workerConfig.dailyUnitBudget },
      });
      recordRun('skipped');
      return summary;
    }

    const cycleIndex = cycle === null ? state.nextCycle() : cycle;
    summary.cycle = cycleIndex;
    const regions = adapter.regions ? workerConfig.regionsForCycle(Math.max(0, cycleIndex - 1)) : [];
    summary.regions = regions;

    const fetched = await adapter.fetchTrends({
      regions,
      maxResults: workerConfig.youtube.maxResults,
      cycle: cycleIndex,
      now,
    });
    summary.fetched = fetched.items.length;
    summary.unitsSpent = fetched.unitsSpent || 0;
    state.addUnits(summary.unitsSpent);

    // Make room before filling it: anything past the window steps aside now,
    // so the feed this cycle publishes into is already the current one.
    summary.retired = await publish.retireExpired({ retentionHours: workerConfig.retentionHours, now, sources: ['mock', 'youtube', 'tiktok', 'instagram', 'facebook', 'x', 'dailymotion', 'vimeo'] });

    const ctx = {
      now,
      refusals: refusalMap(),
      published: publishedMap(),
      priors: stats.allPriors(),
      interests: interests.profile(),
      config: workerConfig,
    };

    const hourCount = publishedInLastHour(now);
    let publishedThisCycle = 0;

    // 1. The rules floor, on every item. 2. Pixels, for a clip we host. 3. The
    // model, as the primary judge, on whatever survived the first two.
    const screened = [];
    for (const item of fetched.items) {
      const rules = judge.judgeClip(item, ctx);
      let decision = rules;
      if (workerConfig.visual.enabled && item.media && item.media.kind === 'file') {
        const check = await visual.analyseFile(item.media.path);
        decision = check.flat ? staticRefusal(rules, check) : { ...rules, evidence: { ...rules.evidence, visual: check } };
      }
      screened.push({ item, decision });
    }
    const model = await reviewWithModel(screened, ctx);
    summary.model = model;

    for (const { item, decision } of screened) {

      if (decision.decision === 'refuse') {
        summary.refused += 1;
        // Only a judgement about the clip itself is remembered. "Already
        // published" is a fact about the past and a cap is a fact about this
        // hour; writing either into the refusal memory would make the desk
        // refuse a clip it had published, which is the opposite of memory.
        if (publish.REMEMBERED_REFUSALS.includes(decision.reasonCode)) {
          publish.rememberRefusal(item, decision);
        }
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'refused',
          reasonCode: decision.reasonCode,
          reasonText: decision.reasonText,
          score: decision.score,
          engine: decision.engine,
          evidence: decision.evidence,
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'refused', reasonCode: decision.reasonCode, reasonText: decision.reasonText });
        continue;
      }

      summary.accepted += 1;

      // Caps are applied after the judgement, never instead of it: a clip that
      // was refused is refused whatever the caps say, and a clip that passed is
      // held rather than silently dropped when the feed is full.
      if (publishedThisCycle >= workerConfig.maxPublishPerCycle) {
        summary.held += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'held',
          reasonCode: 'cycle_cap',
          reasonText: `Held: it passed (score ${decision.score}, "${decision.reasonText}") but this cycle already published ${publishedThisCycle}, the per-cycle cap. It stays a candidate for a later cycle.`,
          score: decision.score,
          engine: decision.engine,
          evidence: decision.evidence,
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'held', reasonCode: 'cycle_cap', reasonText: entry.reason_text });
        continue;
      }
      if (hourCount + publishedThisCycle >= workerConfig.maxPublishPerHour) {
        summary.held += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'held',
          reasonCode: 'hour_cap',
          reasonText: `Held: it passed (score ${decision.score}, "${decision.reasonText}") but ${hourCount + publishedThisCycle} clips already went out this hour, the hourly cap.`,
          score: decision.score,
          engine: decision.engine,
          evidence: decision.evidence,
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'held', reasonCode: 'hour_cap', reasonText: entry.reason_text });
        continue;
      }

      const share = feedShare(now);
      const projected = (share.trends + 1) / Math.max(1, share.total + 1);
      if (share.total >= 10 && projected > workerConfig.feedShareCap) {
        summary.held += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'held',
          reasonCode: 'feed_share_cap',
          reasonText: `Held: the desk already accounts for ${share.trends} of ${share.total} reels in the last day (${Math.round(share.share * 100)}%), and its cap is ${Math.round(workerConfig.feedShareCap * 100)}%. The feed belongs to the people in it.`,
          score: decision.score,
          engine: decision.engine,
          evidence: { ...decision.evidence, feedShare: share },
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'held', reasonCode: 'feed_share_cap', reasonText: entry.reason_text });
        continue;
      }

      try {
        const result = await publish.publishClip(item, decision, adapter);
        publishedThisCycle += 1;
        summary.published += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'published',
          reasonCode: decision.reasonCode,
          reasonText: decision.reasonText,
          score: decision.score,
          engine: decision.engine,
          evidence: { ...decision.evidence, postId: result.postId, hosted: result.hosted, sizeBytes: result.sizeBytes },
          postId: result.postId,
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'published', reasonCode: decision.reasonCode, reasonText: decision.reasonText, postId: result.postId });
      } catch (err) {
        summary.refused += 1;
        const entry = log.record({
          kind: 'clip',
          subjectId: `${item.source}:${item.sourceId}`,
          subjectTitle: item.title,
          decision: 'failed',
          reasonCode: 'publish_failed',
          reasonText: `Failed: the clip passed the judgement (score ${decision.score}) but publishing it failed: ${String(err && err.message).slice(0, 200)}. Nothing was published.`,
          score: decision.score,
          engine: decision.engine,
          evidence: { ...decision.evidence, error: String(err && err.message).slice(0, 300) },
        });
        summary.decisions.push({ id: entry.id, subject: item.title, decision: 'failed', reasonCode: 'publish_failed', reasonText: entry.reason_text });
      }
    }

    const snapshot = stats.snapshot({ now });
    summary.statsSnapshot = snapshot;
    summary.clubs = clubstore.reconcile({ now });

    log.record({
      kind: 'run',
      subjectId: runId,
      decision: summary.published > 0 ? 'published' : fetched.items.length === 0 ? 'quiet' : 'completed',
      reasonCode: fetched.items.length === 0 ? 'nothing_new' : 'cycle_done',
      reasonText:
        fetched.items.length === 0
          ? `Cycle ${cycleIndex} finished quiet: the source returned nothing new for ${regions.join(', ') || 'the configured regions'}. Nothing was invented to fill the gap.`
          : `Cycle ${cycleIndex} on ${regions.join(', ') || 'no region'}: ${summary.fetched} fetched, ${summary.accepted} passed judgement, ${summary.published} published, ${summary.refused} refused, ${summary.held} held, ${summary.retired.length} retired, ${summary.unitsSpent} quota units.`,
      engine: 'rules',
      evidence: {
        fetched: summary.fetched,
        published: summary.published,
        refused: summary.refused,
        held: summary.held,
        retired: summary.retired.length,
        unitsSpent: summary.unitsSpent,
        regions,
      },
    });

    recordRun('completed');
    return summary;
  } catch (err) {
    summary.status = 'failed';
    summary.error = String((err && err.code ? `${err.code}: ` : '') + (err && err.message)).slice(0, 500);
    log.record({
      kind: 'run',
      subjectId: runId,
      decision: 'failed',
      reasonCode: (err && err.code) || 'run_failed',
      reasonText: `Cycle failed: ${summary.error}. Nothing was published from it.`,
      engine: 'rules',
      evidence: { trigger, regions: summary.regions, unitsSpent: summary.unitsSpent },
    });
    recordRun('failed');
    return summary;
  } finally {
    running = false;
  }
}

function schedule(delayMs) {
  timer = setTimeout(async () => {
    await runOnce({ trigger: 'schedule' });
    if (timer !== null) schedule(nextDelayMs());
  }, delayMs);
  if (timer.unref) timer.unref();
}

let clubsTimer = null;

function scheduleClubs(delayMs) {
  clubsTimer = setTimeout(async () => {
    await runClubsOnce({ trigger: 'schedule' });
    if (clubsTimer !== null) scheduleClubs(nextClubsDelayMs());
  }, delayMs);
  if (clubsTimer.unref) clubsTimer.unref();
}

function nextClubsDelayMs() {
  // The club pull has its own clock: the news query is cheap, the channel poll
  // is 2 units, and a cycle every few minutes is enough to keep pages warm.
  const base = Math.max(60, Math.min(workerConfig.quota.clubNewsIntervalSeconds, workerConfig.quota.clubPollIntervalSeconds)) * 1000;
  return Math.round(base * (0.9 + Math.random() * 0.2));
}

function scheduleNews(delayMs) {
  newsTimer = setTimeout(async () => {
    await runNewsOnce({ trigger: 'schedule' });
    if (newsTimer !== null) scheduleNews(nextNewsDelayMs());
  }, delayMs);
  if (newsTimer.unref) newsTimer.unref();
}

function nextNewsDelayMs() {
  const base = workerConfig.news.intervalSeconds * 1000;
  return Math.round(base * (0.9 + Math.random() * 0.2));
}

function nextDelayMs() {
  // A little jitter, so a restart of many instances does not turn into a
  // synchronised hammer on the source at the top of every third minute.
  const base = workerConfig.intervalSeconds * 1000;
  return Math.round(base * (0.9 + Math.random() * 0.2));
}

function start({ initialDelayMs = 5000 } = {}) {
  if (timer || newsTimer || clubsTimer) return { started: false, reason: 'already_running' };
  if (!workerConfig.enabled) return { started: false, reason: 'disabled_by_env' };
  if (!isEnabled()) return { started: false, reason: 'source_switched_off' };
  schedule(initialDelayMs);
  const newsStarted = workerConfig.news.enabled;
  if (newsStarted) scheduleNews(Math.max(2000, initialDelayMs - 2000));
  const clubsStarted = workerConfig.clubs.enabled;
  if (clubsStarted) scheduleClubs(Math.max(3000, initialDelayMs + 5000));
  return {
    started: true,
    videoIntervalSeconds: workerConfig.intervalSeconds,
    newsIntervalSeconds: newsStarted ? workerConfig.news.intervalSeconds : null,
    clubsIntervalSeconds: clubsStarted ? Math.min(workerConfig.quota.clubNewsIntervalSeconds, workerConfig.quota.clubPollIntervalSeconds) : null,
    nextRunInMs: initialDelayMs,
  };
}

function stop() {
  const had = Boolean(timer || newsTimer || clubsTimer);
  if (timer) clearTimeout(timer);
  if (newsTimer) clearTimeout(newsTimer);
  if (clubsTimer) clearTimeout(clubsTimer);
  timer = null;
  newsTimer = null;
  clubsTimer = null;
  return { stopped: had };
}

function isRunning() {
  return timer !== null || newsTimer !== null || clubsTimer !== null;
}

/** Storage the desk is responsible for right now, and what it projects. */
function storageReport() {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS clips, COALESCE(SUM(size_bytes), 0) AS bytes
       FROM worker_clips WHERE decision = 'published' AND retired_at IS NULL`
    )
    .get();
  const avgBytes = row.clips ? Math.round(row.bytes / row.clips) : 0;
  const perHour = (3600 / Math.max(1, workerConfig.intervalSeconds)) * workerConfig.maxPublishPerCycle;
  const projectedBytes = Math.round(avgBytes * perHour * workerConfig.retentionHours);
  return {
    liveClips: row.clips,
    storedBytes: row.bytes,
    avgBytesPerClip: avgBytes,
    retentionHours: workerConfig.retentionHours,
    projectedBytesAtCap: projectedBytes,
    note:
      'Projection assumes every cycle publishes its cap. Retired clips keep their row and attribution and drop their bytes, which is what keeps this number flat instead of growing forever.',
  };
}

function modelStatus() {
  const provider = require('../services/aiProvider');
  const cfg = workerConfig.model;
  const tokens = state.get(`model_tokens:${state.today()}`, { in: 0, out: 0, total: 0 }) || { in: 0, out: 0, total: 0 };
  const cost =
    (tokens.in / 1e6) * cfg.priceInPerMillion + (tokens.out / 1e6) * cfg.priceOutPerMillion;
  return {
    enabled: cfg.enabled,
    configured: provider.isConfigured(),
    driver: provider.driverName(),
    callsToday: Number(state.get(`model_calls:${state.today()}`, 0)) || 0,
    dailyCallBudget: cfg.dailyCallBudget,
    tokensToday: tokens,
    estimatedCostTodayUsd: Math.round(cost * 10000) / 10000,
    batchSize: cfg.batchSize,
    role: 'primary judge of region and meaning; the rules are the floor it cannot overrule',
  };
}

function status() {
  const adapter = sources.ADAPTERS[workerConfig.source] || null;
  const lastRun = db.prepare('SELECT * FROM worker_runs ORDER BY started_at DESC LIMIT 1').get() || null;
  return {
    enabled: isEnabled(),
    schedulerRunning: isRunning(),
    source: workerConfig.source,
    sourceConfigured: adapter && typeof adapter.isConfigured === 'function' ? adapter.isConfigured() : false,
    sourcePlayback: adapter ? adapter.playback : null,
    hostingAllowed: adapter ? adapter.hostingAllowed : false,
    mediaPolicy: workerConfig.mediaPolicy,
    intervalSeconds: workerConfig.intervalSeconds,
    regions: {
      primary: workerConfig.primaryRegion,
      rotating: workerConfig.rotatingRegions,
      thisCycle: workerConfig.regionsForCycle(Math.max(0, Number(state.get('cycle', 0)))),
    },
    retentionHours: workerConfig.retentionHours,
    caps: {
      perCycle: workerConfig.maxPublishPerCycle,
      perHour: workerConfig.maxPublishPerHour,
      feedShare: workerConfig.feedShareCap,
      minScore: workerConfig.minScore,
    },
    quota: {
      unitsToday: state.unitsToday(),
      dailyBudget: workerConfig.dailyUnitBudget,
      costPerCall: adapter ? adapter.unitsPerCall : null,
      // The real YouTube budget, with the clubs counted in it. Trends are
      // arithmetic (cycles a day times regions a cycle), the club pull is
      // (polls a day times clubs a cycle times units a poll), and what is left
      // is what is actually left.
      youtube: (() => {
        const q = quota.report();
        const cyclesPerDay = Math.round(86400 / Math.max(1, workerConfig.intervalSeconds));
        const regionsPerCycle = workerConfig.regionsForCycle(0).length;
        const trendsPerDay = cyclesPerDay * regionsPerCycle;
        const clubInterval = Math.max(
          60,
          Math.min(workerConfig.quota.clubNewsIntervalSeconds, workerConfig.quota.clubPollIntervalSeconds)
        );
        const clubCyclesPerDay = Math.round(86400 / clubInterval);
        const clubPollsPerDay = clubCyclesPerDay * workerConfig.quota.clubsPerCycle;
        const clubUnitsPerDay = clubPollsPerDay * workerConfig.quota.pollUnits;
        const unresolved = db.prepare("SELECT COUNT(*) AS n FROM clubs WHERE channel_id = '' AND status != 'retired'").get().n;
        return {
          ...q,
          reserveForTrends: workerConfig.quota.reserveForTrends,
          trendsPerDay,
          clubPollsPerDay,
          clubUnitsPerDay,
          channelResolvesPending: unresolved,
          channelResolveUnits: unresolved * workerConfig.quota.resolveChannelUnits,
          projectedPerDay: trendsPerDay + clubUnitsPerDay,
          leftAfterProjection: q.left - trendsPerDay - clubUnitsPerDay,
        };
      })(),
    },
    feedShare: feedShare(Date.now()),
    storage: storageReport(),
    boredom: require('./mixer').boredom(),
    clubs: {
      enabled: workerConfig.clubs.enabled,
      schedulerRunning: clubsTimer !== null,
      perCycle: workerConfig.quota.clubsPerCycle,
      newsIntervalSeconds: workerConfig.quota.clubNewsIntervalSeconds,
      channelPollIntervalSeconds: workerConfig.quota.clubPollIntervalSeconds,
      pages: db.prepare("SELECT COUNT(*) AS n FROM clubs WHERE status = 'page'").get().n,
      candidates: db.prepare("SELECT COUNT(*) AS n FROM clubs WHERE status = 'candidate'").get().n,
    },
    news: {
      enabled: workerConfig.news.enabled,
      schedulerRunning: newsTimer !== null,
      intervalSeconds: workerConfig.news.intervalSeconds,
      caps: {
        perCycle: workerConfig.news.maxPublishPerCycle,
        perHour: workerConfig.news.maxPublishPerHour,
        feedShare: workerConfig.news.feedShareCap,
      },
      retentionHours: workerConfig.news.retentionHours,
      feeds: rss.feeds().map((feed) => ({ outlet: feed.outlet, url: feed.url, region: feed.region })),
      lastRun: db.prepare("SELECT * FROM worker_runs WHERE source = 'rss' ORDER BY started_at DESC LIMIT 1").get() || null,
    },
    interests: interests.profile(),
    model: modelStatus(),
    visual: { enabled: workerConfig.visual.enabled, ffmpegAvailable: visual.ffmpegAvailable() },
    feedback: stats.summary(),
    counts: log.counts(),
    lastRun: lastRun
      ? {
          id: lastRun.id,
          startedAt: lastRun.started_at,
          finishedAt: lastRun.finished_at,
          status: lastRun.status,
          fetched: lastRun.fetched,
          published: lastRun.published,
          refused: lastRun.refused,
          unitsSpent: lastRun.units_spent,
          error: lastRun.error || null,
        }
      : null,
    adapters: sources.catalogue(),
  };
}

/** The switch: stop the loop, hide every clip, leave the app up. */
async function setSourceEnabled(enabled) {
  setEnabled(enabled);
  let hidden = 0;
  if (!enabled) {
    stop();
    const info = db
      .prepare("UPDATE worker_clips SET hidden = 1 WHERE decision = 'published' AND hidden = 0")
      .run();
    hidden = info.changes;
  } else {
    const info = db
      .prepare("UPDATE worker_clips SET hidden = 0 WHERE decision = 'published' AND hidden = 1")
      .run();
    hidden = info.changes;
    if (workerConfig.enabled) { schedule(2000); if (workerConfig.news.enabled) scheduleNews(1500); }
  }
  log.record({
    kind: 'run',
    subjectId: 'source-switch',
    decision: enabled ? 'source_on' : 'source_off',
    reasonCode: enabled ? 'switch_on' : 'switch_off',
    reasonText: enabled
      ? `Source switched on: ${hidden} clip(s) visible again and the loop restarted.`
      : `Source switched off: the loop stopped and ${hidden} clip(s) left every feed. The app itself keeps serving everything else.`,
    engine: 'rules',
    evidence: { hidden },
  });
  return { enabled, hidden, schedulerRunning: isRunning() };
}

module.exports = { runOnce, runNewsOnce, runClubsOnce, runKindsOnce, start, stop, isRunning, status, storageReport, setSourceEnabled, isEnabled, feedShare };
