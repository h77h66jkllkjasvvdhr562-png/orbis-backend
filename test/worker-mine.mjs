#!/usr/bin/env node
// Subject mining: names out of ingested items, kept only when they repeat.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mine = require('../src/worker/mine.js');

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

const w = mine.words('الأهلي يهزم الزمالك 2-1 في الدوري');
check('words keep Arabic names and drop the score punctuation', w.includes('الأهلي') && w.includes('الزمالك') && !w.includes('-'), w);
check('diacritics are stripped', mine.words('مُبَارَاة').every((word) => !/[\u064B-\u0652]/.test(word)), mine.words('مُبَارَاة'));
check('a function word is not a name', mine.isName('في') === false && mine.isName('من') === false);
check('a number is not a name', mine.isName('2026') === false);
check('a club name is a name', mine.isName('الأهلي') === true && mine.isName('الزمالك') === true);

const harvest = mine.harvest({ limit: 50 });
check('harvest reads published items', harvest.read >= 0 && typeof harvest.kept === 'number', harvest);
check('a name kept by the harvest appears in more than one item',
  harvest.names.every((row) => row.hits >= 2), harvest.names.slice(0, 5));

check('a name behind a generic channel word is the subject speaking for itself',
  mine.classifyTitle('نادي الهلال السعودي - AlHilal Saudi Club', 'الهلال') === 'official');
check('a name that leads the title is a creator channel',
  mine.classifyTitle('الترجي الرياضي التونسي في القلب', 'الترجي') === 'creator');
check('a name buried inside another phrase is not that subject',
  mine.classifyTitle('أميرة ريال مدريد 👑💙', 'مدريد') === null);
check('a possessive fan page does not pass as the subject',
  mine.classifyTitle('صوت الزمالك - Sout El Zamalek', 'الزمالك') === null);

check('normalise folds Arabic letter variants so a title test is not fooled by spelling',
  mine.normalise('الأهلي') === mine.normalise('الاهلي'), [mine.normalise('الأهلي'), mine.normalise('الاهلي')]);

const none = await mine.resolveCandidates({ budget: 0 });
check('a zero budget spends no requests', none.attempted === 0 && none.accepted === 0, none);

const report = mine.report();
check('the report counts candidates by state', Array.isArray(report.totals), report.totals);

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
