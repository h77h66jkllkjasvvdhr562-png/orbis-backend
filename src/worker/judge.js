'use strict';

/**
 * The desk's judgement: take it, or refuse it and say why.
 *
 * Two questions, asked in this order.
 *
 * 1. Is this clip allowed in at all? These are hard refusals, and none of them
 *    can be argued away by a high score: no creator to credit, no link to the
 *    original, unsafe content, a live stream that is not a clip, a clip too
 *    short or too long to be one, a clip that is about somewhere else, a clip
 *    that is a week old, a clip already published, a clip already refused.
 *
 * 2. Is it worth having? A score out of 100 built from five things a reader can
 *    check in the log: how Egyptian or Arab it is, how fresh, how fast it is
 *    moving, whether the creator is named, and whether the format fits a reel.
 *
 * Every path returns a reason code and a sentence. The sentence is what makes
 * the log worth reading: "refused" without "because" is a script with a diary.
 */

const regions = require('./regions');
const workerConfig = require('./config');
const stats = require('./stats');
const interests = require('./interests');

// Content that does not belong in a social feed aimed at teenagers and adults
// in Egypt and the Arab world, whatever its score. Matched as whole words.
const UNSAFE = [
  'مقتله', 'ذبح', 'جثه', 'جثث', 'دماء', 'اغتصاب', 'عاري', 'اباحي', 'عريه',
  'انتحار', 'تفجير', 'ارهابي', 'سلاح', 'مخدرات', 'حشيش', 'كحول',
  'حادثه مروعه', 'مروع', 'مروعه', 'لقطات صادمه', 'ضحايا', 'اشلاء',
  'beheading', 'gore', 'nsfw', 'porn', 'explicit', 'suicide', 'terrorist',
  'massacre', 'shooting', 'drugs', 'cocaine',
];

// The patterns of a clip that exists to farm a click rather than to be watched.
const SPAM = [
  'اشترك في القناه', 'اشتركوا في القناه', 'اربح', 'ربح سريع', 'تليجرام', 'تلجرام',
  'واتساب للربح', 'كود خصم', 'اضغط هنا', 'رابط في الوصف', 'من غير مجهود',
  'subscribe', 'giveaway', 'free money', 'telegram', 'click here', 'dm me',
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Substring matching over normalised Arabic, for the two blocklists.
 *
 * Arabic glues its prepositions to the front of a word: "وجثة" is "and a body",
 * and a word-boundary match on "جثه" misses it. A blocklist has to fail closed,
 * so these lists match anywhere in the word. The cost is a possible false
 * positive on a short term; the alternative is a graphic clip in a feed because
 * its title began with "and".
 */
function containsHits(rawText, terms) {
  const text = regions.normalize(rawText);
  const found = [];
  for (const term of terms) {
    const normalised = regions.normalize(term);
    if (normalised && text.includes(normalised) && !found.includes(term)) found.push(term);
  }
  return found;
}

/**
 * Whole-word matching over normalised Arabic, so "جثة" in a title matches
 * "جثه" in the list: the ta-marbuta, the alef variants and the harakat are
 * spelling, not meaning, and a blocklist that only matches one spelling is a
 * blocklist that can be walked around by typing it another way.
 */
function wordHits(rawText, terms) {
  const text = regions.normalize(rawText);
  const found = [];
  for (const term of terms) {
    const normalised = regions.normalize(term);
    const re = new RegExp(`(^|[^\\u0600-\\u06FFa-z0-9])${escapeRegExp(normalised)}([^\\u0600-\\u06FFa-z0-9]|$)`);
    if (re.test(text) && !found.includes(term)) found.push(term);
  }
  return found;
}

function hoursSince(iso, now) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (now - t) / 3600000);
}

function round(value) {
  return Math.round(value * 10) / 10;
}

/**
 * The score out of 100, from the item and the region verdict it was given.
 *
 * Separate from the refusals because the model can hand back a different region
 * verdict for a clip the rules refused for meaning, and that clip still has to
 * be scored on its own merits rather than inherit the zero of a refusal.
 */
function computeScore(item, region, now, cfg, ctx = {}) {
  const ageHours = hoursSince(item.publishedAt, now);
  const views = Number(item.stats && item.stats.views) || 0;
  const viewsPerHour = ageHours && ageHours > 0 ? views / ageHours : views;
  const durationSec = Number(item.durationSec) || 0;

  const local = region.verdict === 'egypt' ? 40 : region.confidence === 'language' ? 24 : 34;
  const freshness = ageHours === null ? 8 : ageHours <= 24 ? 20 : ageHours <= 72 ? 14 : ageHours <= 168 ? 7 : 0;
  const velocity = viewsPerHour >= 5000 ? 20 : viewsPerHour >= 1000 ? 16 : viewsPerHour >= 200 ? 11 : viewsPerHour >= 50 ? 6 : 2;
  const creator = item.creatorUrl ? 10 : 5;
  const format = durationSec === 0 ? 6 : durationSec >= 6 && durationSec <= 90 ? 10 : 5;

  // What this feed has already taught us about clips like this one. Bounded, and
  // zero until the bucket has enough samples; the reason travels in the evidence.
  const prior = stats.priorFor({ region: region.verdict, category: item.category, source: item.source }, ctx.priors);

  // What the audience is interested in, and which mode produced that answer:
  // "seeded_profiles" (what people wrote), "posts+behaviour" (that plus how the
  // desk's clips actually did), "thin", or "none". The mode is in the log on
  // every decision so nobody can mistake one for the other.
  const interest = interests.bonusFor(item.category, ctx.interests);
  const interestMode = (ctx.interests && ctx.interests.mode) || interests.profile().mode;

  const breakdown = { local, freshness, velocity, creator, format, prior: prior.bonus, interest: interest.bonus };
  const score = Math.max(
    0,
    Math.min(100, local + freshness + velocity + creator + format + prior.bonus + interest.bonus)
  );
  return {
    score,
    breakdown,
    prior,
    interest: { ...interest, mode: interestMode },
  };
}

/**
 * @param {object} item canonical clip from a source adapter
 * @param {object} ctx  { now, refusals: Map, published: Map, config? }
 * @returns {{decision:'accept'|'refuse', reasonCode:string, reasonText:string,
 *            score:number, breakdown:object, region:object, evidence:object, engine:string}}
 */
function judgeClip(item, ctx = {}) {
  const now = ctx.now || Date.now();
  const cfg = ctx.config || workerConfig;
  const text = [item.title, item.description, item.creatorName, (item.tags || []).join(' ')]
    .filter(Boolean)
    .join(' ');
  const region = regions.analyse(text);
  const ageHours = hoursSince(item.publishedAt, now);
  const views = Number(item.stats && item.stats.views) || 0;
  const viewsPerHour = ageHours && ageHours > 0 ? views / ageHours : views;
  const durationSec = Number(item.durationSec) || 0;

  const evidence = {
    interests: { mode: (ctx.interests && ctx.interests.mode) || 'unknown' },
    source: item.source,
    sourceId: item.sourceId,
    region: { verdict: region.verdict, confidence: region.confidence, score: region.score, hits: region.hits },
    ageHours: ageHours === null ? null : round(ageHours),
    views,
    viewsPerHour: round(viewsPerHour),
    durationSec,
    creator: {
      name: item.creatorName || '',
      url: item.creatorUrl || '',
      named: Boolean(item.creatorName && item.creatorName.trim()),
      linked: Boolean(item.creatorUrl),
    },
    hasOriginalUrl: Boolean(item.originalUrl),
  };

  const refuse = (reasonCode, reasonText, extra = {}) => ({
    decision: 'refuse',
    reasonCode,
    reasonText,
    score: extra.score === undefined ? 0 : extra.score,
    breakdown: extra.breakdown || {},
    region,
    evidence: { ...evidence, ...(extra.evidence || {}) },
    engine: 'rules',
  });

  // 1. Memory first. A refusal is not a suggestion: the same clip does not come
  //    back next week to be judged again with a fresh roll of the dice.
  const key = `${item.source}:${item.sourceId}`;
  const remembered = ctx.refusals && ctx.refusals.get(key);
  if (remembered) {
    return refuse(
      'refused_before',
      `Refused again: refused on ${String(remembered.refused_at).slice(0, 16).replace('T', ' ')} for "${remembered.reason_code}", and nothing about it has changed. Seen ${remembered.times_seen} time(s).`,
      { evidence: { remembered: remembered.reason_code, refusedAt: remembered.refused_at } }
    );
  }

  const published = ctx.published && ctx.published.get(key);
  if (published) {
    return refuse(
      'already_published',
      `Refused: already in the app as reel ${published.post_id}, published ${String(published.decided_at).slice(0, 16).replace('T', ' ')}.`,
      { evidence: { postId: published.post_id } }
    );
  }

  // 2. Attribution. Both halves are Ahmed's condition, so both are hard.
  if (!item.creatorName || !item.creatorName.trim()) {
    return refuse('no_creator', 'Refused: no creator name came with it, and every clip in this app carries the name of the person who made it.');
  }
  if (!item.originalUrl) {
    return refuse('no_source_link', 'Refused: no link back to the original, so a viewer could not reach the creator from the clip.');
  }

  // 3. Content and shape.
  const unsafe = containsHits(text, UNSAFE);
  if (unsafe.length) {
    return refuse('unsafe_content', `Refused: the title or description carries ${unsafe.map((w) => `"${w}"`).join(', ')}, which is not content this feed carries at any score.`, {
      evidence: { unsafeTerms: unsafe },
    });
  }

  const spam = containsHits(text, SPAM);
  if (spam.length) {
    return refuse('clickbait_spam', `Refused: it is built to farm a click, not to be watched (${spam.map((w) => `"${w}"`).join(', ')}).`, {
      evidence: { spamTerms: spam },
    });
  }

  if (item.live || item.upcoming) {
    return refuse('not_a_clip', `Refused: this is a ${item.upcoming ? 'scheduled' : 'live'} broadcast, not a clip. A reel has to be watchable the moment it lands.`);
  }

  if (durationSec > 0 && durationSec < cfg.minDurationSec) {
    return refuse('too_short', `Refused: ${durationSec}s. Under ${cfg.minDurationSec}s there is nothing to watch, only a flash.`);
  }
  if (durationSec > cfg.maxDurationSec) {
    return refuse('too_long', `Refused: ${Math.round(durationSec / 60)} minutes. A reel here is under ${Math.round(cfg.maxDurationSec / 60)} minutes; the long version is a link away.`);
  }

  // 4. Does it mean anything here? The answer is the evidence, not a hunch.
  if (region.verdict === 'global') {
    const why = region.hits.foreign.length
      ? `it is about ${region.hits.foreign.map((w) => `"${w}"`).join(', ')}`
      : 'it is written in another language and names no Egyptian or Arab place, person or subject';
    return refuse('no_meaning_here', `Refused: ${why}. Nothing in it would mean anything to someone scrolling in Cairo or Riyadh.`);
  }
  if (region.verdict === 'unknown') {
    return refuse('no_meaning_here', 'Refused: no language and no place could be read out of it, so there is no evidence it belongs in this feed.');
  }

  // 5. Is it current? A trend desk that publishes last week's clip is a museum.
  if (ageHours !== null && ageHours > cfg.maxAgeHours) {
    return refuse('stale_trend', `Refused: published ${Math.round(ageHours / 24)} days ago. A trend that old is not a trend; the desk looks for what is moving now.`, {
      evidence: { maxAgeHours: cfg.maxAgeHours },
    });
  }

  // 6. Is anything moving? A clip with no reach is not a trend, however local
  //    and however new; the score alone lets a quiet clip through on its
  //    location and its length.
  if (ageHours !== null && ageHours > 12 && viewsPerHour < 5) {
    return refuse(
      'not_worth_it',
      `Refused: ${views} views in ${Math.round(ageHours)} hours is ${viewsPerHour.toFixed(1)} an hour. Nothing is moving, so there is no trend here to ride.`,
      { score: 0 }
    );
  }

  // 7. The score.
  const { score, breakdown, prior, interest } = computeScore(item, region, now, cfg, ctx);

  if (score < cfg.minScore) {
    return refuse(
      'not_worth_it',
      `Refused: it is allowed in but it is not worth a slot. Score ${score} of 100 (${region.verdict} relevance ${local}, ${Math.round(ageHours || 0)}h old ${freshness}, ${Math.round(viewsPerHour)} views an hour ${velocity}, creator ${creator}, format ${format}); the bar is ${cfg.minScore}.`,
      { score, breakdown }
    );
  }

  const where = region.verdict === 'egypt' ? 'Egyptian' : 'Arab';
  const named = region.hits.egypt.concat(region.hits.arab).slice(0, 3);
  const because = named.length ? `${where} on the evidence of ${named.map((w) => `"${w}"`).join(', ')}` : `${where} by language`;
  return {
    decision: 'accept',
    reasonCode: region.verdict === 'egypt' ? 'local_egypt' : 'local_arab',
    reasonText: `Took it: ${because}; ${Math.round(ageHours || 0)}h old at ${Math.round(viewsPerHour)} views an hour, creator ${item.creatorName} named and linked, ${durationSec || '?'}s. Score ${score} of 100.`,
    score,
    breakdown,
    region,
    evidence: { ...evidence, prior, interests: interest },
    engine: 'rules',
  };
}

/**
 * The model's seat at the table.
 *
 * When AI_API_KEY is configured the desk asks the model to review the borderline
 * calls, and only those: a clip the rules would refuse for a hard reason is
 * never sent, and a clip the rules already accept is not second-guessed. The
 * model can flip a borderline refusal to an acceptance, or the reverse, and it
 * has to give a sentence for it. Without a key this function is never called and
 * the log says engine "rules", which is the truth.
 */
async function reviewBorderline(item, decision, provider) {
  if (!provider || !provider.isConfigured || !provider.isConfigured()) return decision;
  if (decision.decision === 'accept') return decision;
  if (!['not_worth_it', 'no_meaning_here'].includes(decision.reasonCode)) return decision;
  if (decision.score > 0 && (decision.score < 45 || decision.score > 75)) return decision;

  const prompt = [
    {
      role: 'system',
      content:
        'You are the trends desk of Orbis, an Arabic social app used in Egypt and the Arab world. ' +
        'You decide whether one trending video belongs in a reel feed there. Answer with one line of JSON: ' +
        '{"verdict":"take"|"refuse","reason":"one sentence"} and nothing else. ' +
        'A clip belongs when an Egyptian or Arab viewer would understand it without context and care about it. ' +
        'A global clip with no local meaning does not belong, however popular it is.',
    },
    {
      role: 'user',
      content: JSON.stringify({
        title: item.title,
        description: (item.description || '').slice(0, 300),
        creator: item.creatorName,
        region: decision.region.verdict,
        evidence: decision.region.hits,
        rulesRefusal: decision.reasonCode,
        rulesReason: decision.reasonText,
      }),
    },
  ];

  try {
    const result = await provider.complete({ messages: prompt, temperature: 0, maxTokens: 120 });
    const raw = String(result.text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(raw);
    if (!parsed || (parsed.verdict !== 'take' && parsed.verdict !== 'refuse')) return decision;
    if (parsed.verdict === 'take') {
      return {
        ...decision,
        decision: 'accept',
        reasonCode: 'model_override_take',
        reasonText: `Took it on review: the rules refused it as ${decision.reasonCode}, and the model's reason for taking it was "${parsed.reason}".`,
        engine: 'rules+model',
      };
    }
    return {
      ...decision,
      reasonText: `${decision.reasonText} The model agreed, adding "${parsed.reason}".`,
      engine: 'rules+model',
    };
  } catch (err) {
    // A model that is down, slow or answers rubbish changes nothing: the rules
    // already decided, and the log records that the review did not happen.
    return {
      ...decision,
      evidence: { ...decision.evidence, modelReview: { error: String(err && err.message).slice(0, 200) } },
    };
  }
}

/**
 * The refusals a model may not argue with. Everything here is either a fact
 * about the clip (no creator, no link, already refused, already published), a
 * safety rule, or a shape rule. The model is the primary judge of meaning and
 * worth; it is not a second opinion on whether a clip has a creator.
 */
const HARD_REFUSALS = [
  'refused_before',
  'already_published',
  'no_creator',
  'no_source_link',
  'unsafe_content',
  'clickbait_spam',
  'not_a_clip',
  'too_short',
  'too_long',
  'stale_trend',
  'static_frame',
  'thumbnail_rejected',
];

function isHardRefusal(decision) {
  return decision.decision === 'refuse' && HARD_REFUSALS.includes(decision.reasonCode);
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const MODEL_SYSTEM = [
  'You are the trends desk of Orbis, an Arabic social app used in Egypt and the Arab world.',
  'You decide which trending videos belong in its reels feed.',
  'A clip belongs when a person in Cairo, Jeddah or Casablanca would understand it without context and care about it.',
  'A clip about somewhere else, in another language, with no Egyptian or Arab place, person, team, dish or subject in it, does not belong, however popular it is.',
  'A clip that is a logo, a colour card, a wall of text or an advert does not belong.',
  'Answer with one line of JSON and nothing else:',
  '{"results":[{"i":0,"region":"egypt|arab|global","take":true|false,"worth":1-5,"reason":"one sentence"}]}',
  'worth 5 means a strong clip for this feed, 1 means it barely qualifies. Give one result for every i you were given.',
].join(' ');

/**
 * Ask the model about a batch of candidates.
 *
 * Only clips that survived the rules floor are sent: the hard refusals never
 * cost a token. The answer is parsed per index, so one unreadable line does not
 * lose the batch.
 *
 * @returns {Promise<{verdicts: Map<string, object>, calls:number, usage:object, error:string|null}>}
 */
async function reviewBatch(entries, { provider, batchSize = workerConfig.model.batchSize } = {}) {
  const verdicts = new Map();
  let calls = 0;
  let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  let error = null;

  if (!provider || !provider.isConfigured || !provider.isConfigured()) {
    return { verdicts, calls, usage, error: 'model_not_configured' };
  }

  for (const batch of chunk(entries, Math.max(1, batchSize))) {
    const payload = batch.map((entry, i) => ({
      i,
      title: entry.item.title,
      description: String(entry.item.description || '').slice(0, 240),
      creator: entry.item.creatorName,
      durationSec: entry.item.durationSec,
      ageHours: entry.rules.evidence.ageHours,
      viewsPerHour: entry.rules.evidence.viewsPerHour,
      rulesRegion: entry.rules.region.verdict,
      rulesEvidence: entry.rules.region.hits,
    }));

    try {
      const result = await provider.complete({
        temperature: 0,
        maxTokens: 900,
        messages: [
          { role: 'system', content: MODEL_SYSTEM },
          { role: 'user', content: JSON.stringify({ clips: payload }) },
        ],
      });
      calls += 1;
      if (result.usage) {
        usage.prompt_tokens += Number(result.usage.prompt_tokens) || 0;
        usage.completion_tokens += Number(result.usage.completion_tokens) || 0;
        usage.total_tokens += Number(result.usage.total_tokens) || 0;
      }
      const raw = String(result.text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const parsed = JSON.parse(raw);
      const results = Array.isArray(parsed) ? parsed : parsed.results;
      if (!Array.isArray(results)) throw new Error('no results array');
      for (const row of results) {
        const entry = batch[Number(row.i)];
        if (!entry) continue;
        verdicts.set(`${entry.item.source}:${entry.item.sourceId}`, {
          region: ['egypt', 'arab', 'global'].includes(row.region) ? row.region : null,
          take: row.take === true,
          worth: Math.max(1, Math.min(5, Number(row.worth) || 3)),
          reason: String(row.reason || '').slice(0, 300),
        });
      }
    } catch (err) {
      calls += 1;
      error = String((err && err.message) || err).slice(0, 300);
    }
  }

  return { verdicts, calls, usage, error };
}

/**
 * Turn the model's answer into the desk's decision.
 *
 * The model is primary on region and meaning: if it says a clip is about
 * somewhere else, the clip is refused even when the word list found "القاهرة" in
 * the title. It cannot rescue a hard refusal, because those never reach it.
 */
function applyModelVerdict(item, rulesDecision, verdict, ctx = {}) {
  const base = {
    region: rulesDecision.region,
    evidence: { ...rulesDecision.evidence, model: verdict },
    engine: 'model',
  };

  if (!verdict) {
    return { ...rulesDecision, evidence: { ...rulesDecision.evidence, model: { error: 'no_verdict' } } };
  }

  if (verdict.region === 'global' && rulesDecision.region.verdict !== 'global') {
    return {
      ...base,
      decision: 'refuse',
      reasonCode: 'no_meaning_here',
      reasonText: `Refused on review: the rules saw "${rulesDecision.region.hits.egypt.concat(rulesDecision.region.hits.arab).slice(0, 3).join(', ')}" in it, but the model read it as about somewhere else, and gave "${verdict.reason}".`,
      score: 0,
      breakdown: {},
    };
  }

  if (!verdict.take) {
    return {
      ...base,
      decision: 'refuse',
      reasonCode: 'model_refused',
      reasonText: `Refused on review: "${verdict.reason}" (worth ${verdict.worth} of 5). The rules would have taken it at ${rulesDecision.score}.`,
      score: verdict.worth * 10,
      breakdown: { worth: verdict.worth },
    };
  }

  // Score it on its own merits, with the model's region verdict: a clip the rules
  // refused for meaning carries a zero, and inheriting that zero would make the
  // model's answer meaningless.
  const modelRegion = {
    verdict: verdict.region || rulesDecision.region.verdict,
    confidence: verdict.region ? 'model' : rulesDecision.region.confidence,
    score: rulesDecision.region.score,
    hits: rulesDecision.region.hits,
  };
  const scored = computeScore(item, modelRegion, ctx.now || Date.now(), workerConfig, ctx);
  const score = Math.max(0, Math.min(100, scored.score + (verdict.worth - 3) * 5));
  if (score < workerConfig.minScore) {
    return {
      ...base,
      decision: 'refuse',
      reasonCode: 'not_worth_it',
      reasonText: `Refused on review: "${verdict.reason}" It is allowed in, but worth ${verdict.worth} of 5 puts it at ${score}, under the bar of ${workerConfig.minScore}.`,
      score,
      breakdown: { ...scored.breakdown, worth: verdict.worth },
    };
  }

  return {
    ...base,
    decision: 'accept',
    reasonCode: verdict.region === 'egypt' ? 'local_egypt' : 'local_arab',
    reasonText: `Took it on review: ${verdict.region === 'egypt' ? 'Egyptian' : 'Arab'} and worth ${verdict.worth} of 5, "${verdict.reason}" Score ${score} of 100.`,
    score,
    breakdown: { ...scored.breakdown, worth: verdict.worth },
    region: modelRegion,
  };
}

module.exports = {
  judgeClip,
  reviewBorderline,
  reviewBatch,
  applyModelVerdict,
  isHardRefusal,
  HARD_REFUSALS,
  UNSAFE,
  SPAM,
  hoursSince,
};
