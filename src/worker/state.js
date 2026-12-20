'use strict';

/**
 * Small durable values: the switch, the cycle counter, today's quota spend.
 * They live in the database, not in memory, because the one thing a restart must
 * not do is forget that the source was switched off.
 */

const db = require('../db');

const select = db.prepare('SELECT value FROM worker_state WHERE key = ?');
const upsert = db.prepare(
  `INSERT INTO worker_state (key, value, updated_at) VALUES (@key, @value, @updated_at)
   ON CONFLICT(key) DO UPDATE SET value = @value, updated_at = @updated_at`
);

function get(key, fallback = null) {
  const row = select.get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch (err) {
    return row.value;
  }
}

function set(key, value) {
  upsert.run({ key, value: JSON.stringify(value), updated_at: new Date().toISOString() });
  return value;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/** Units spent against the source's daily quota. */
function unitsToday() {
  return Number(get(`units:${today()}`, 0)) || 0;
}

function addUnits(n) {
  if (!n) return unitsToday();
  return set(`units:${today()}`, unitsToday() + n);
}

function nextCycle() {
  const next = Number(get('cycle', 0)) + 1;
  set('cycle', next);
  return next;
}

module.exports = { get, set, today, unitsToday, addUnits, nextCycle };
