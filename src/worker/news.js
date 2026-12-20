'use strict';

/**
 * News, judged the way clips are judged.
 *
 * Same discipline, different object: an item is taken or refused with a reason,
 * refusals are remembered, and a news item with no outlet named is refused for
 * the same reason a clip with no creator is refused. What changes is the shape
 * of the thing: a news item is a post in the feed, not a reel, and its "media" is
 * a link to the outlet's own page.
 *
 * What is deliberately not here: rewriting the headline. The desk quotes the
 * outlet's title as published and puts the outlet's name and the link on it.
 * A rewritten headline is the desk's words in the outlet's mouth.
 */

const db = require('../db');
const workerConfig = require('./config');
const regions = require('./regions');
const interests = require('./interests');
const judge = require('./judge');
const clubstore = require('./clubstore');
const textclean = require('./textclean');

/**
 * A picture for every card: the video's own thumbnail, or the outlet's own mark
 * from the publisher's domain - never something invented here.
 */
const OUTLET_DOMAINS = {
  'raseef22': 'raseef22.net',
  'عرب 48': 'arab48.com',
  'arab48': 'arab48.com',
  'الجزيرة': 'aljazeera.net',
  'bbc عربي': 'bbc.com',
};

function imageFor(item) {
  if (item.thumbnailUrl) return item.thumbnailUrl;
  if (item.source === 'youtube' && item.sourceId) return `https://i.ytimg.com/vi/${item.sourceId}/hqdefault.jpg`;
  try {
    const host = new URL(item.originalUrl).hostname.replace(/^www\./, '');
    if (host && !/google\./.test(host)) return `https://www.google.com/s2/favicons?domain=${host}&sz=256`;
  } catch (error) {
    /* fall through to the outlet map */
  }
  // A Google News link carries no publisher host, so the outlet's own domain
  // comes from the small map above rather than from the redirect URL.
  const outlet = String(item.outlet || item.creatorName || '').trim().toLowerCase();
  const mapped = OUTLET_DOMAINS[outlet];
  if (mapped) return `https://www.google.com/s2/favicons?domain=${mapped}&sz=256`;
  return null;
}

const MAX_AGE_HOURS = 24;

// Graphic or explicit, not "the story is about something unpleasant".
const NEWS_UNSAFE = ['جثة', 'جثث', 'أشلاء', 'اشلاء', 'دماء', 'ذبح', 'لقطات صادمة', 'لقطات صادمه', 'عاري', 'إباحي', 'اباحي', 'اغتصاب'];
const MIN_TITLE = 18;

function hoursSince(iso, now) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (now - t) / 3600000);
}

function round(value) {
  return Math.round(value * 10) / 10;
}

/**
 * @returns {{decision:'accept'|'refuse', reasonCode:string, reasonText:string, score:number,
 *            breakdown:object, region:object, evidence:object, engine:string}}
 */
function judgeNews(item, ctx = {}) {
  const now = ctx.now || Date.now();
  const cfg = ctx.config || workerConfig;
  // A page filling itself is judged by the same rules with one difference it has
  // to declare: the bar for "worth a slot in the general feed" and the age limit
  // are the caller's, because a club's own news is still its news at 48 hours old.
  const maxAgeHours = Number(ctx.maxAgeHours) > 0 ? Number(ctx.maxAgeHours) : MAX_AGE_HOURS;
  const text = [item.title, item.description, item.outlet].filter(Boolean).join(' ');
  const region = regions.analyse(text);
  const ageHours = hoursSince(item.publishedAt, now);

  const interestForEvidence = ctx.interests ? ctx.interests.mode : 'unknown';
  const evidence = {
    interests: { mode: interestForEvidence },
    source: item.source,
    sourceId: item.sourceId,
    outlet: String(item.outlet || item.creatorName || ''),
    region: { verdict: region.verdict, confidence: region.confidence, hits: region.hits },
    ageHours: ageHours === null ? null : round(ageHours),
    titleLength: (item.title || '').length,
    sourceWeight: item.sourceWeight || 0,
  };

  const refuse = (reasonCode, reasonText, extra = {}) => ({
    decision: 'refuse',
    reasonCode,
    reasonText,
    score: extra.score || 0,
    breakdown: extra.breakdown || {},
    region,
    evidence: { ...evidence, ...(extra.evidence || {}) },
    engine: 'rules',
  });

  const key = `${item.source}:${item.sourceId}`;
  const remembered = ctx.refusals && ctx.refusals.get(key);
  if (remembered) {
    return refuse(
      'refused_before',
      `Refused again: this story was refused on ${String(remembered.refused_at).slice(0, 16).replace('T', ' ')} for "${remembered.reason_code}". Seen ${remembered.times_seen} time(s).`
    );
  }
  const published = ctx.published && ctx.published.get(key);
  if (published) {
    return refuse('already_published', `Refused: already in the feed as post ${published.post_id}, published ${String(published.decided_at).slice(0, 16).replace('T', ' ')}.`);
  }

  // The outlet is the news version of the creator: no name, no item. A channel
  // upload names its channel rather than an outlet, and a channel is a
  // publisher, so the check is on whichever of the two the item carries.
  const publisher = String(item.outlet || item.creatorName || '').trim();
  if (!publisher) {
    return refuse('no_outlet', 'Refused: no outlet name came with it. Every story in this feed says who published it, the way every clip names who made it.');
  }
  if (!item.originalUrl) {
    return refuse('no_source_link', 'Refused: no link to the story on the outlet\'s own site, so a reader could not check it.');
  }
  // A video title is not a headline: "Work. Focus. Progress." is what a club
  // posts, and refusing it for being short would throw away the club's own
  // channel. The thin-title rule is for news.
  const minTitle = ctx.video ? 6 : MIN_TITLE;
  if (!item.title || item.title.trim().length < minTitle) {
    return refuse('thin_title', `Refused: "${item.title || ''}" is too short to be a headline; it says nothing a reader could decide to read.`);
  }

  // A news blocklist, not the video one. A headline saying "إرهابي" or "تفجير"
  // is reporting the news, not showing it; what does not belong is graphic
  // imagery, explicit content and the words a crime report uses for a body.
  // The unsafe list is about graphic imagery and explicit content in what the app
  // shows. An audio episode or a long piece is words about a subject, and a word
  // like "دماء" in an episode title is the topic, not a picture.
  const unsafeHits = ctx.longForm ? [] : NEWS_UNSAFE.filter((term) => text.includes(term));
  if (unsafeHits.length) {
    return refuse('unsafe_content', `Refused: the headline carries ${unsafeHits.slice(0, 3).map((w) => `"${w}"`).join(', ')}, which this feed does not carry whatever the outlet.`, { evidence: { unsafeTerms: unsafeHits } });
  }

  // A channel's own upload is not an anonymous news item. It has an owner, a
  // name and a link, and the desk already accepted the channel after the title
  // test - so age and score rank it, they do not refuse it. The floor stays
  // exactly where it was for a general feed, which is where the junk lives.
  const fromChannel = Boolean(ctx.fromChannel);
  if (!fromChannel && ageHours !== null && ageHours > maxAgeHours) {
    return refuse('stale_news', `Refused: published ${Math.round(ageHours)} hours ago. News older than ${maxAgeHours} hours is not news in a feed that refreshes every minute.`);
  }

  if (!ctx.video && region.verdict === 'global' && region.arabicRatio < 0.2) {
    return refuse('not_in_arabic', `Refused: the headline is not in Arabic and names no Arab place. This feed is Arabic first.`);
  }

  // Score: how local, how fresh, how solid the outlet, how much this audience
  // cares about the category, and what the record says about that category.
  const local = region.verdict === 'egypt' ? 40 : region.confidence === 'language' ? 26 : 34;
  const freshness = ageHours === null ? 10 : ageHours <= 2 ? 25 : ageHours <= 6 ? 18 : ageHours <= 12 ? 10 : 4;
  const outlet = Math.min(10, Math.max(0, Number(item.sourceWeight) || 0));
  const interest = interests.bonusFor('news', ctx.interests);
  evidence.interests = { mode: (ctx.interests && ctx.interests.mode) || 'unknown', bonus: interest.bonus, why: interest.why };
  const prior = ctx.priors ? require('./stats').priorFor({ region: region.verdict, category: 'news', source: 'rss' }, ctx.priors) : { bonus: 0, why: 'no_priors' };

  const breakdown = { local, freshness, outlet, interest: interest.bonus, prior: prior.bonus };
  const score = Math.max(0, Math.min(100, local + freshness + outlet + interest.bonus + prior.bonus));

  if (!fromChannel && score < cfg.minScore) {
    return refuse(
      'not_worth_it',
      `Refused: allowed in but not worth a slot. Score ${score} of 100 (local ${local}, freshness ${freshness}, outlet ${outlet}, interest ${interest.bonus}, record ${prior.bonus}); the bar is ${cfg.minScore}.`,
      { score, breakdown, evidence: { ...evidence, interest: interest.why, prior: prior.why } }
    );
  }

  if (fromChannel && score < cfg.minScore) {
    return {
      decision: 'accept',
      reasonCode: 'channel_upload_ranked_low',
      reasonText: `Took it: ${item.outlet}'s own upload, ${Math.round(ageHours || 0)}h old, score ${score} of 100 - under the bar of ${cfg.minScore}, so it is ranked low rather than dropped. A channel the desk accepted is a source, not a candidate.`,
      score,
      breakdown,
      region,
      evidence: { ...evidence, interest: interest.why, prior: prior.why, floor: 'channel_upload' },
      engine: 'rules',
    };
  }

  return {
    decision: 'accept',
    reasonCode: region.verdict === 'egypt' ? 'local_egypt' : 'local_arab',
    reasonText: `Took it: ${item.outlet} on ${region.verdict === 'egypt' ? 'an Egyptian' : 'an Arab'} story, ${Math.round(ageHours || 0)}h old, score ${score} of 100 (interest ${interest.bonus}: ${interest.why}).`,
    score,
    breakdown,
    region,
    evidence: { ...evidence, interest: interest.why, prior: prior.why },
    engine: 'rules',
  };
}

/** The caption is the attribution: headline, outlet, a short read-on label, and nothing invented. */
function captionFor(item) {
  const lines = [item.title.trim()];
  if (item.description && item.description.length > 40) {
    let description = item.description.slice(0, 220).trim();
    // A feed that repeats its headline as the first line of the description
    // gives the reader the same sentence twice.
    const title = item.title.trim();
    if (description.startsWith(title)) description = description.slice(title.length).trim();
    if (description.length > 40) lines.push(description);
  }
  lines.push(`المصدر: ${item.outlet}`);
  return lines.join('\n').slice(0, 2000);
}


/**
 * Velocity, computed before the insert: how many items of this kind arrived in
 * the last six hours, over how old this one is. Stored so the mixer and the log
 * can rank on it without recomputing.
 */
function velocityForItem(item, now = Date.now()) {
  const kinds = require('./kinds');
  const mixer = require('./mixer');
  const kind = kinds.kindOfCategory(item.category);
  const since = new Date(now - 6 * 3600 * 1000).toISOString();
  const recent = db
    .prepare("SELECT COUNT(*) AS n FROM worker_clips c JOIN posts p ON p.id = c.post_id WHERE c.decision = 'published' AND p.category = ? AND c.decided_at >= ?")
    .get(kind, since).n;
  const ageHours = item.publishedAt ? Math.max(0.25, (now - Date.parse(item.publishedAt)) / 3600000) : 0.25;
  return mixer.velocityFor({ kind, ageHours, recentInKind: recent + 1 });
}

/**
 * Publish one accepted story as a post, through the same createPost path every
 * other post uses, and record it in worker_clips so memory, retirement and the
 * switch apply to news exactly as they apply to clips.
 */
function publishNews(item, decision, createPost) {
  const already = db
    .prepare("SELECT post_id FROM worker_clips WHERE source = ? AND source_id = ? AND decision = 'published'")
    .get(item.source, item.sourceId);
  if (already) return { postId: already.post_id, duplicate: true };

  const crypto = require('crypto');
  const publishModule = require('./publish');
  const desk = publishModule.ensureDesk();
  const now = new Date().toISOString();

  // The card says who published it, not who ran the pipeline.
  const publisher = require('./publishers').ensurePublisher({
    name: item.outlet || item.creatorName || 'مصدر',
    avatarUrl: item.thumbnailUrl || null,
  });
  const postId = createPost({
    userId: publisher.id,
    body: {
      content: textclean.cleanText(captionFor(item), { max: 600 }),
      kind: 'post',
      mediaUrl: imageFor(item),
      // A clip with a playable embed is a video, not a picture of one. The
      // thumbnail stays in mediaUrl so the client has a poster frame too.
      mediaType:
        item.embedUrl || (item.source === 'youtube' && item.sourceId) ? 'video' : 'image',
      title: textclean.cleanText(item.title, { max: 200 }),
      category: item.category || 'news',
      city: '',
      seriesName: 'أخبار',
    },
  });

  // A story pulled by a club's query belongs to that club only when the text
  // does not name a club itself. "الأهلي يتحدى الرجاء" arriving through الرجاء's
  // query is an الأهلي story, and a chip that says الرجاء teaches the reader to
  // ignore chips. A channel upload is the club's own by definition.
  const observedClub = clubstore.observeItem(item, item.outlet || 'rss', { postId });
  const ownChannel = item.source === 'youtube' || item.via === 'channel_rss';
  // Coming from a club's query is not evidence that the story is about it: a
  // query for ريال مدريد returns a piece about النصر. Only the text tags a news
  // item; the query's club is used for a channel upload, which is its own.
  const clubId = ownChannel ? item.clubId || observedClub : observedClub;
  db.prepare(
    `INSERT INTO worker_clips (
       id, source, source_id, title, creator_name, creator_url, original_url, embed_url,
       thumbnail_url, duration_sec, published_at, region, region_score, quality_score,
       decision, reason_code, reason_text, post_id, media_url, storage_key, size_bytes,
       hidden, club_id, velocity, first_seen_at, decided_at
     ) VALUES (
       @id, @source, @source_id, @title, @creator_name, @creator_url, @original_url, @embed_url,
       @thumbnail_url, 0, @published_at, @region, @region_score, @quality_score,
       'published', @reason_code, @reason_text, @post_id, '', '', 0,
       0, @club_id, @velocity, @first_seen_at, @decided_at
     )`
  ).run({
    club_id: clubId,
    velocity: velocityForItem(item, Date.parse(now) || Date.now()),
    id: crypto.randomUUID(),
    source: item.source,
    source_id: item.sourceId,
    title: item.title || '',
    creator_name: item.outlet || '',
    creator_url: '',
    original_url: item.originalUrl || '',
    // Embed, never a copy: a platform that lets us show its player gets an
    // embed URL here; one that does not gets an empty string and a plain link.
    // Embed, never a copy. YouTube's embed URL is predictable from the video id,
    // so a clip the desk publishes is always playable in the app.
    embed_url:
      item.embedUrl ||
      (item.source === 'youtube' && item.sourceId ? `https://www.youtube.com/embed/${item.sourceId}` : ''),
    // A card with no image is a blank in the scroll. YouTube serves a thumbnail
    // at a predictable URL from the video id, so it never has to be missing.
    thumbnail_url:
      item.thumbnailUrl ||
      (item.source === 'youtube' && item.sourceId ? `https://i.ytimg.com/vi/${item.sourceId}/hqdefault.jpg` : ''),
    published_at: item.publishedAt || null,
    region: decision.region.verdict,
    region_score: decision.region.score,
    quality_score: decision.score,
    reason_code: decision.reasonCode,
    reason_text: decision.reasonText,
    post_id: postId,
    first_seen_at: now,
    decided_at: now,
  });

  return { postId };
}

module.exports = { judgeNews, captionFor, publishNews, imageFor, MAX_AGE_HOURS };
