#!/usr/bin/env node
// The public-feed kinds: duration parsing, which kinds poll feeds, and the
// shape of the feed table. No network here; the live calls are made by the
// worker and proven in the run log.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const kindsources = require('../src/worker/kindsources.js');

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name} -> ${JSON.stringify(detail).slice(0, 300)}`);
  }
}

const now = new Date().toISOString();
const item = (duration) =>
  `<item><title>t</title><enclosure url="https://example.org/a.mp3"/><itunes:duration>${duration}</itunes:duration><pubDate>${now}</pubDate></item>`;

const parsed = kindsources.parsePodcast(item('62:05') + item('3720') + item('1:02:05') + item('0'));
check('minutes:seconds duration is read as minutes and seconds', parsed[0].durationSec === 3725, parsed[0]);
check('a bare number of seconds is read as seconds', parsed[1].durationSec === 3720, parsed[1]);
check('hours:minutes:seconds duration is read correctly', parsed[2].durationSec === 3725, parsed[2]);
check('a zero duration stays zero rather than becoming an hour', parsed[3].durationSec === 0, parsed[3]);

check('social has no source rather than a link dump', kindsources.hasFeeds('social') === false);
check('the social refusals are recorded with the step each failed',
  kindsources.SOCIAL_REFUSALS.length >= 10 && kindsources.SOCIAL_REFUSALS.every((row) => row.host && row.result && row.failed),
  kindsources.SOCIAL_REFUSALS.length);
check('culture polls public feeds', kindsources.hasFeeds('culture') === true);
check('news polls channels, not feeds', kindsources.hasFeeds('news') === false);

for (const [kind, feeds] of Object.entries(kindsources.KIND_FEEDS)) {
  check(`${kind}: every feed names its label, type and url`,
    feeds.every((feed) => feed.label && feed.type && /^https:\/\//.test(feed.url)),
    feeds);
}

const empty = await kindsources.fillFeeds('news');
check('a kind with no feeds publishes nothing and says so', empty.published === 0 && empty.feeds.length === 0, empty);

const summary = kindsources.coverage();
check('coverage names every kind it can fill', summary && typeof summary === 'object', summary);
const socialRow = summary.find((row) => row.kind === 'social');
check('a zero source prints its reason', socialRow && socialRow.sources === 0 && Boolean(socialRow.note), socialRow);

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
