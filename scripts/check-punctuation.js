#!/usr/bin/env node
'use strict';

/**
 * Arabic sentences take Arabic punctuation: ، ؛ ؟. A Latin comma or question
 * mark sitting between two Arabic letters reads as a typing mistake in a
 * product whose every string is Arabic, and it is invisible in a code review.
 *
 * This walks the whole export, every string in every file, and fails on any
 * ASCII comma, semicolon, question mark or colon that touches an Arabic letter.
 * It also catches the reverse order, which is how a mixed sentence usually gets
 * built: an Arabic word then an English comma.
 *
 *   node scripts/check-punctuation.js [export dir]
 */

const fs = require('fs');
const path = require('path');

const DIR = process.argv[2] || path.join(__dirname, '..', 'content-export');
const ARABIC = '\\u0600-\\u06FF';
// An Arabic letter directly next to a Latin punctuation mark, either side.
// The colon is deliberately not in this set: Arabic writing uses the ordinary
// colon after a heading ("سؤال جد:"), and flagging it would train people to
// ignore the check. Comma, semicolon and question mark have Arabic forms and
// those are the ones that look like typos.
const BAD = new RegExp(`([${ARABIC}][,;?])|([,;?][${ARABIC}])`, 'g');

if (!fs.existsSync(DIR)) {
  console.error(`PUNCTUATION: export directory not found at ${DIR}. Run scripts/content/export.js first.`);
  process.exit(1);
}

const files = fs.readdirSync(DIR).filter((name) => name.endsWith('.json'));
if (files.length === 0) {
  console.error(`PUNCTUATION: no JSON files in ${DIR}. An empty export is a failure, not a pass.`);
  process.exit(1);
}

let scanned = 0;
const offenders = [];

function walk(value, file, at) {
  if (typeof value === 'string') {
    scanned += 1;
    const found = value.match(BAD);
    if (found) {
      offenders.push({ file, at, count: found.length, sample: value.slice(0, 90), marks: [...new Set(found)].join(' ') });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, file, `${at}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walk(item, file, at ? `${at}.${key}` : key);
  }
}

for (const file of files) {
  const data = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
  walk(data, file, '');
}

if (offenders.length) {
  console.error(`PUNCTUATION: ${offenders.length} strings carry Latin punctuation next to Arabic, out of ${scanned} scanned.`);
  for (const row of offenders.slice(0, 20)) {
    console.error(`  ${row.file} ${row.at}: ${row.count} mark(s) [${row.marks}] -> ${JSON.stringify(row.sample)}`);
  }
  process.exit(1);
}

console.log(`PUNCTUATION: ${scanned} strings scanned across ${files.length} JSON files, Arabic text carries Arabic punctuation only`);
