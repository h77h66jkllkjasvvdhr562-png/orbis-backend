'use strict';

/**
 * The trends desk as the rest of the server sees it: one require, one router,
 * one start and one stop. Everything the worker owns is under src/worker, and
 * the only edits outside it are the schema block in db.js, one filter line in
 * services/visibility.js, the mount in app.js and the start in server.js.
 */

const runner = require('./runner');
const log = require('./log');
const judge = require('./judge');
const reports = require('./reports');
const sources = require('./sources');
const publish = require('./publish');
const news = require('./news');
const interests = require('./interests');
const state = require('./state');
const workerConfig = require('./config');
const clubstore = require('./clubstore');

// The club catalogue is copied into the database when the server starts, so a
// fresh install has all thirteen clubs and a club page is never a 404.
clubstore.ensureClubs();
// The taxonomy and the kind sources are rows too: a fresh install has them.
require('./kinds').ensureKinds();
require('./kindsources').ensureSources();

module.exports = {
  start: runner.start,
  stop: runner.stop,
  runOnce: runner.runOnce,
  runNewsOnce: runner.runNewsOnce,
  runClubsOnce: runner.runClubsOnce,
  runKindsOnce: runner.runKindsOnce,
  fillClub: clubstore.fillFromSources,
  status: runner.status,
  storageReport: runner.storageReport,
  setSourceEnabled: runner.setSourceEnabled,
  isEnabled: runner.isEnabled,
  isRunning: runner.isRunning,
  log,
  judge,
  reports,
  sources,
  publish,
  news,
  interests,
  state,
  config: workerConfig,
};
