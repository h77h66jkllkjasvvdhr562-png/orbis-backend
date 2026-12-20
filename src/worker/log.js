'use strict';

/**
 * The decision log. Every call the desk makes is written here, accepted or
 * refused, with the reason it gave itself at the time and the evidence it looked
 * at. It is append-only: a decision that turned out to be wrong stays visible as
 * wrong, and a later correction is a new row rather than an edit.
 *
 * This is the difference between a worker and a script. A script's history is
 * whatever its last run happened to print.
 */

const crypto = require('crypto');
const db = require('../db');

const insert = db.prepare(`
  INSERT INTO worker_decisions (id, at, kind, subject_id, subject_title, decision, reason_code, reason_text, score, engine, evidence, post_id)
  VALUES (@id, @at, @kind, @subject_id, @subject_title, @decision, @reason_code, @reason_text, @score, @engine, @evidence, @post_id)
`);

function record(entry) {
  const row = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    kind: entry.kind || 'clip',
    subject_id: entry.subjectId || '',
    subject_title: entry.subjectTitle || '',
    decision: entry.decision || '',
    reason_code: entry.reasonCode || '',
    reason_text: entry.reasonText || '',
    score: entry.score === undefined || entry.score === null ? null : Math.round(entry.score),
    engine: entry.engine || 'rules',
    evidence: JSON.stringify(entry.evidence || {}),
    post_id: entry.postId || null,
  };
  insert.run(row);
  return row;
}

function mapRow(row) {
  let evidence = {};
  try {
    evidence = JSON.parse(row.evidence || '{}');
  } catch (err) {
    evidence = { unparsed: String(row.evidence).slice(0, 200) };
  }
  return {
    id: row.id,
    at: row.at,
    kind: row.kind,
    subjectId: row.subject_id,
    subjectTitle: row.subject_title,
    decision: row.decision,
    reasonCode: row.reason_code,
    reasonText: row.reason_text,
    score: row.score,
    engine: row.engine,
    evidence,
    postId: row.post_id,
  };
}

/** Newest first. Filters are optional and exact. */
function list({ limit = 100, kind = null, decision = null, since = null } = {}) {
  const where = [];
  const bind = { limit: Math.min(Math.max(Number(limit) || 100, 1), 500) };
  if (kind) {
    where.push('kind = @kind');
    bind.kind = kind;
  }
  if (decision) {
    where.push('decision = @decision');
    bind.decision = decision;
  }
  if (since) {
    where.push('at >= @since');
    bind.since = since;
  }
  const sql = `SELECT * FROM worker_decisions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT @limit`;
  return db.prepare(sql).all(bind).map(mapRow);
}

function counts() {
  const rows = db
    .prepare('SELECT kind, decision, COUNT(*) AS n FROM worker_decisions GROUP BY kind, decision')
    .all();
  const out = { clip: {}, report: {}, run: {} };
  for (const row of rows) {
    if (!out[row.kind]) out[row.kind] = {};
    out[row.kind][row.decision] = row.n;
  }
  return out;
}

module.exports = { record, list, counts };
