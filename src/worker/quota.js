'use strict';

/**
 * The YouTube quota, as a ledger rather than a hope.
 *
 * 10,000 units a day by default, resetting at midnight Pacific, and every call
 * the desk makes is written down against the day it was made. That is what lets
 * the status page say what is left before anything spends it: clubs pull their
 * own channels, and a club poll is 2 units, so the number of clubs polled per
 * cycle is a budget decision and not a preference.
 *
 *   https://developers.google.com/youtube/v3/determine_quota_cost
 */

const db = require('../db');
const workerConfig = require('./config');

const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The quota day is a Pacific day, because that is when YouTube resets it. */
function day(now = Date.now()) {
  return DAY_FORMAT.format(new Date(now));
}

function spend({ source, units = 0, calls = 1, now = Date.now() }) {
  const n = Number(units) || 0;
  if (!source || n <= 0) return report(now);
  db.prepare(
    `INSERT INTO quota_usage (day, source, units, calls, updated_at)
     VALUES (@day, @source, @units, @calls, @at)
     ON CONFLICT(day, source) DO UPDATE SET
       units = units + @units, calls = calls + @calls, updated_at = @at`
  ).run({ day: day(now), source, units: n, calls: Number(calls) || 1, at: new Date(now).toISOString() });
  return report(now);
}

function report(now = Date.now()) {
  const d = day(now);
  const rows = db.prepare('SELECT source, units, calls FROM quota_usage WHERE day = ?').all(d);
  const bySource = {};
  let spent = 0;
  for (const row of rows) {
    bySource[row.source] = { units: row.units, calls: row.calls };
    spent += row.units;
  }
  const budget = workerConfig.quota.dailyUnits;
  return { day: d, budget, spent, left: Math.max(0, budget - spent), bySource };
}

/** Can this call be afforded, with the reserve for the trend desk kept intact? */
function canSpend(units, { now = Date.now(), reserve = 0 } = {}) {
  const state = report(now);
  return state.left - reserve >= (Number(units) || 0);
}

module.exports = { day, spend, report, canSpend };
