#!/usr/bin/env node
// Live channels: embed only, honest label, never a reel.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const live = require('../src/worker/live.js');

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

const items = live.liveItems();
check('there is at least one live channel', items.length > 0, items.length);
check('every live entry embeds the channel stream and links back to the channel',
  items.every((item) => item.embedUrl.startsWith('https://www.youtube.com/embed/live_stream?channel=') && item.originalUrl.startsWith('https://www.youtube.com/channel/')),
  items.map((item) => item.embedUrl));
check('a live entry is its own kind, never a reel', items.every((item) => item.kind === 'live'), items.map((item) => item.kind));
check('a live entry has no duration, because it has no end', items.every((item) => item.durationSec === 0));
check('the label names the channel and does not claim a check we did not make',
  items.every((item) => item.title.startsWith('بث مباشر — ') && !item.title.includes('مباشر الآن')),
  items.map((item) => item.title));
check('the entry says what happens when the channel is not broadcasting',
  items.every((item) => /إن لم تكن تبث الآن/.test(item.description)), items[0].description);
check('the outlet is named on every entry', items.every((item) => item.outlet && item.creatorName === item.outlet));

const first = live.publishLive();
const second = live.publishLive();
check('a live card is published once and then refreshed, not re-served',
  second.published === 0 && second.existing === items.length && first.published + first.existing === items.length,
  { first: first.published, second: second.published, existing: second.existing });

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
