'use strict';

/**
 * What one reader is into, learned from what they do.
 *
 * Every signal is stored with the subject it points at and the kind of subject
 * it is, and every signal decays. A follow is the strongest and the slowest to
 * fade; a like is strong and short; an open is weak and gone in days. That is
 * what makes the feed follow what he is into now instead of what he was into in
 * November.
 *
 * A signal lifts its subject a lot and its kind a little: follow برشلونة and
 * برشلونة rises hard and football rises a little, so a comedy like can reach the
 * next comedy without drowning the clubs.
 */

const db = require('../db');

// Half-lives in days, printed wherever the profile is explained.
const HALF_LIVES = {
  follow: 90,
  like: 21,
  comment: 30,
  share: 45,
  open: 3,
  watch: 14,
};

const SIGNAL_WEIGHTS = {
  follow: 5,
  like: 2,
  comment: 2.5,
  share: 3,
  open: 0.5,
  watch: 1.5,
};

// How much of a subject's lift spills onto its kind.
const KIND_SPILL = 0.25;
const MAX_SUBJECT_BONUS = 30;
const MAX_KIND_BONUS = 10;

const recordStmt = db.prepare(
  `INSERT INTO profile_signals (id, user_id, signal, subject_id, subject_kind, post_id, progress, created_at)
   VALUES (@id, @user_id, @signal, @subject_id, @subject_kind, @post_id, @progress, @created_at)`
);

function record(userId, { signal, subjectId = null, subjectKind = null, postId = null, progress = null, at = null }) {
  if (!userId || !SIGNAL_WEIGHTS[signal]) return null;
  const id = `sig_${Math.random().toString(36).slice(2, 12)}`;
  recordStmt.run({
    id,
    user_id: userId,
    signal,
    subject_id: subjectId,
    subject_kind: subjectKind,
    post_id: postId,
    progress: progress === null ? null : Number(progress),
    created_at: at || new Date().toISOString(),
  });
  return id;
}

function decayedWeight(row, now) {
  const base = SIGNAL_WEIGHTS[row.signal] || 0;
  const halfLife = HALF_LIVES[row.signal] || 30;
  const ageDays = Math.max(0, (now - Date.parse(row.created_at)) / 86400000);
  const progressFactor = row.signal === 'watch' ? Math.min(1, Math.max(0.1, Number(row.progress) || 0.5)) : 1;
  return base * progressFactor * Math.pow(0.5, ageDays / halfLife);
}

/**
 * The profile as numbers: a lift per subject and a smaller lift per kind.
 * @returns {{subjects: Map<string, number>, kinds: Map<string, number>, signals: number, hasSignals: boolean}}
 */
function affinities(userId, { now = Date.now() } = {}) {
  const subjects = new Map();
  const kinds = new Map();
  if (!userId) return { subjects, kinds, signals: 0, hasSignals: false };

  const rows = db.prepare('SELECT signal, subject_id, subject_kind, progress, created_at FROM profile_signals WHERE user_id = ?').all(userId);
  for (const row of rows) {
    const weight = decayedWeight(row, now);
    if (row.subject_id) subjects.set(row.subject_id, (subjects.get(row.subject_id) || 0) + weight);
    if (row.subject_kind) kinds.set(row.subject_kind, (kinds.get(row.subject_kind) || 0) + weight * KIND_SPILL);
  }
  return { subjects, kinds, signals: rows.length, hasSignals: rows.length > 0 };
}

/** The lift an item gets, bounded so a profile can never swamp the mix. */
function bonusFor(item, profile) {
  if (!profile || !profile.hasSignals) return { bonus: 0, why: 'no_signals' };
  const subject = item.subjectId ? profile.subjects.get(item.subjectId) || 0 : 0;
  const kind = item.subjectKind ? profile.kinds.get(item.subjectKind) || 0 : 0;
  const subjectBonus = Math.min(MAX_SUBJECT_BONUS, subject * 8);
  const kindBonus = Math.min(MAX_KIND_BONUS, kind * 4);
  return {
    bonus: Math.round((subjectBonus + kindBonus) * 10) / 10,
    subjectBonus: Math.round(subjectBonus * 10) / 10,
    kindBonus: Math.round(kindBonus * 10) / 10,
    why: subject ? 'subject_affinity' : kind ? 'kind_affinity' : 'none',
  };
}

/** Follow a subject: the strongest, longest-lived signal there is. */
function follow(userId, { subjectId, subjectKind }) {
  db.prepare('INSERT OR IGNORE INTO subject_follows (user_id, subject_id, subject_kind, created_at) VALUES (?, ?, ?, ?)').run(
    userId,
    subjectId,
    subjectKind,
    new Date().toISOString()
  );
  return record(userId, { signal: 'follow', subjectId, subjectKind });
}

function unfollow(userId, { subjectId }) {
  db.prepare('DELETE FROM subject_follows WHERE user_id = ? AND subject_id = ?').run(userId, subjectId);
  db.prepare("DELETE FROM profile_signals WHERE user_id = ? AND subject_id = ? AND signal = 'follow'").run(userId, subjectId);
  return true;
}

function follows(userId) {
  return db.prepare('SELECT subject_id, subject_kind, created_at FROM subject_follows WHERE user_id = ?').all(userId);
}

module.exports = { record, affinities, bonusFor, follow, unfollow, follows, HALF_LIVES, SIGNAL_WEIGHTS, KIND_SPILL };
