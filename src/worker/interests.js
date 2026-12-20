'use strict';

/**
 * What the audience is interested in, as far as we can honestly know it.
 *
 * There are no real users yet. So this reads the only interests that exist: the
 * categories of the posts in the seeded corpus, written by the seeded profiles.
 * When the desk's own clips start collecting views and likes, those counts join
 * in and the profile says so.
 *
 * It is audience-wide, not per-person. One feed is published for everyone, so
 * publish-time selection can only reflect what the audience as a whole is
 * interested in. Per-person weighting belongs at read time, in the feed ranking,
 * where the viewer is known. Saying "personalised" about this would be a lie,
 * and saying nothing would let it become "everyone sees what the desk likes".
 */

const db = require('../db');
const workerConfig = require('./config');

const CATEGORY_AR = {
  general: 'عام', food: 'أكل', sport: 'رياضة', travel: 'سفر', economy: 'اقتصاد',
  news: 'أخبار', events: 'فعاليات', weather: 'طقس', music: 'موسيقى', tech: 'تكنولوجيا',
};

/** Posts by real people, by category. The desk's own account is excluded. */
function postDistribution() {
  const rows = db
    .prepare(
      `SELECT p.category AS category, COUNT(*) AS n
       FROM posts p JOIN users u ON u.id = p.user_id
       WHERE u.username <> ? AND p.deleted_at IS NULL
       GROUP BY p.category`
    )
    .all(workerConfig.desk.username);
  return rows.filter((row) => row.category && row.n > 0);
}

/** How the desk's published clips actually did, by category. */
function behaviourDistribution() {
  const rows = db
    .prepare(
      `SELECT p.category AS category, SUM(s.views) AS views,
              SUM(s.likes + 2 * s.comments) AS engagement, COUNT(*) AS n
       FROM worker_clip_stats s
       JOIN worker_clips c ON c.id = s.clip_id
       JOIN posts p ON p.id = c.post_id
       GROUP BY p.category`
    )
    .all();
  return rows.filter((row) => row.category && row.n > 0);
}

/**
 * @returns {{mode:string, total:number, categories:Array, note:string}}
 */
function profile() {
  const posts = postDistribution();
  const behaviour = behaviourDistribution();
  const totalPosts = posts.reduce((sum, row) => sum + row.n, 0);
  const totalBehaviour = behaviour.reduce((sum, row) => sum + row.n, 0);

  const merged = new Map();
  for (const row of posts) {
    merged.set(row.category, { category: row.category, posts: row.n, views: 0, engagement: 0, samples: 0 });
  }
  for (const row of behaviour) {
    const entry = merged.get(row.category) || { category: row.category, posts: 0, views: 0, engagement: 0, samples: 0 };
    entry.views = Number(row.views) || 0;
    entry.engagement = Number(row.engagement) || 0;
    entry.samples = Number(row.n) || 0;
    merged.set(row.category, entry);
  }

  const categories = [...merged.values()];
  const behaviourWeight = totalBehaviour >= 20 ? 1 : 0;

  // Share of attention: post volume while there is no behaviour, a blend of post
  // volume and engagement once there is. Both are shares, so a category cannot
  // win by being common and popular at once.
  let shares = [];
  if (behaviourWeight) {
    const totalEngagement = categories.reduce((sum, c) => sum + c.engagement, 0) || 1;
    shares = categories.map((c) => ({
      ...c,
      share: 0.5 * ((c.posts || 0) / (totalPosts || 1)) + 0.5 * (c.engagement / totalEngagement),
    }));
  } else {
    shares = categories.map((c) => ({ ...c, share: (c.posts || 0) / (totalPosts || 1) }));
  }

  const active = shares.filter((c) => c.share > 0);
  const average = active.length ? active.reduce((sum, c) => sum + c.share, 0) / active.length : 0;

  return {
    mode: totalBehaviour >= 20 ? 'posts+behaviour' : totalPosts >= 20 ? 'seeded_profiles' : totalPosts > 0 ? 'thin' : 'none',
    total: totalPosts,
    behaviourSamples: totalBehaviour,
    averageShare: Math.round(average * 1000) / 1000,
    categories: active
      .sort((a, b) => b.share - a.share)
      .map((c) => ({
        category: c.category,
        label: CATEGORY_AR[c.category] || c.category,
        share: Math.round(c.share * 1000) / 1000,
        posts: c.posts,
        samples: c.samples,
        views: c.views,
        engagement: c.engagement,
      })),
    note:
      totalBehaviour >= 20
        ? 'Weighted by what people posted and by how the desk clips actually did.'
        : 'Weighted by the categories in the seeded profiles only. No real behaviour exists yet; the counts join in once there is.',
  };
}

/**
 * The adjustment a category gets, bounded by the same limit the priors use.
 * Reported with its reason, so a reader sees "food is 18% of posts against 8%
 * average" rather than a number with no history.
 */
function bonusFor(category, prof) {
  const cfg = workerConfig.feedback;
  if (!cfg.enabled) return { bonus: 0, why: 'feedback_disabled' };
  const current = prof || profile();
  if (current.mode === 'none' || !current.categories.length) return { bonus: 0, why: 'no_interests_recorded' };
  const entry = current.categories.find((c) => c.category === category);
  if (!entry) return { bonus: 0, why: `nothing recorded for ${category}` };
  const delta = entry.share - current.averageShare;
  const bonus = Math.max(-cfg.maxBonus, Math.min(cfg.maxBonus, Math.round(delta * 40)));
  return {
    bonus,
    why: `${entry.category} is ${Math.round(entry.share * 100)}% of recorded interest against ${Math.round(current.averageShare * 100)}% average (${current.mode})`,
  };
}

module.exports = { profile, bonusFor, postDistribution, behaviourDistribution, CATEGORY_AR };
